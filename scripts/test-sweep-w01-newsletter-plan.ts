/**
 * W-01 — a newsletter PLANNING turn must not be read as an image turn, and a
 * reply that claims an image was delivered must never be left in pieces when no
 * image was rendered (buzzygrok #20328 item 5, #20501 HOLD).
 *
 * A person asks for a one-week project plan to launch a monthly newsletter, with
 * milestones by day and a single next action. The model runs plan_dates and its
 * plan naturally talks about the work (banners, logos, posters). Before the fix
 * the honest-artifact guard's broad claimsImage() matched one of those plan
 * sentences (an image noun next to a claim verb like "Here's / with a banner and
 * logo") and stripped the opening line, or — because a plan_dates turn renders
 * no document — replaced the WHOLE plan with the image-turn apology:
 *
 *   "I did not produce an image on that turn — nothing was rendered and nothing
 *    was saved. Ask me to draw it and I will."
 *
 * The guard must only act on a DIRECT picture-in-this-reply claim (a hard false
 * promise when no image was rendered) and must leave planning prose that merely
 * names banners/logos/posters as work 100% intact. It must also never return a
 * bare, dangling "You can download it below." after stripping the claiming
 * sentence, with no image behind it.
 *
 * This runs the whole turn hermetically via a local stand-in gateway (no
 * network, no spend) and pins guardImageDelivery directly on the exact strings
 * from the review.
 *
 * Run: npx tsx scripts/test-sweep-w01-newsletter-plan.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { guardImageDelivery, HONEST_NO_IMAGE_SENTENCE } from "../src/lib/buzzy/artReply";

const PLAN_ANSWER =
  "Here's your one-week plan to launch your monthly newsletter, with a banner and logo for the header:\n" +
  "Days 1–2: set up the subscriber list and the welcome email.\n" +
  "Days 3–4: write issue one.\n" +
  "Day 5: design a poster for the bakery window.\n" +
  "Your single next action today: create the subscriber signup page.";

let failures = 0;
function check(ok: unknown, what: string) {
  try {
    assert.ok(ok, what);
    console.log("  ok   " + what);
  } catch (e: any) {
    failures += 1;
    console.log("  FAIL " + what + " — " + e.message);
  }
}

function handleGateway(req: any, res: any, body: string) {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ object: "list", data: [{ id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } }] }),
    );
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  if (payload?.stream === true) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const frame = (o: unknown) => res.write("data: " + JSON.stringify(o) + "\n\n");
    frame({ model, choices: [{ delta: { content: PLAN_ANSWER } }] });
    frame({ model, choices: [{ delta: {}, finish_reason: "stop" }] });
    frame({ model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } });
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      model,
      choices: [{ message: { role: "assistant", content: PLAN_ANSWER }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
  );
}

// ── guardImageDelivery, directly, on the exact review strings ────────────────
// No image rendered; no document; no book. Everything that claims a delivered
// picture must land on the honest no-image line (or return planning prose
// intact), never on a bare orphan "You can download it below.".
const NO = { renderedImage: false, bookPictures: false, renderedDocText: false };
console.log("\nguardImageDelivery direct cases (no image, no document):");

// (a) "I generated the image." + a download tail MUST NOT come back as just
//     "You can download it below." — the user is told no image was produced.
const aOut = guardImageDelivery("I generated the image. You can download it below.", NO);
check(aOut !== "You can download it below.", "(a) not left with a dangling 'You can download it below.'");
check(aOut.includes("did not produce an image"), "(a) tells the user no image was produced");
check(aOut === HONEST_NO_IMAGE_SENTENCE, "(a) collapses to the honest no-image line");

// (b) "Here's your image…" with no image behind it → the honest fallback.
const bOut = guardImageDelivery("Here's your image. It's blue and shows a lighthouse at dusk.", NO);
check(bOut.includes("did not produce an image"), "(b) tells the user no image was produced");
check(bOut === HONEST_NO_IMAGE_SENTENCE, "(b) collapses to the honest no-image line");

// (c) The full newsletter plan — planning prose stays intact, never stripped,
//     never replaced with the image apology.
const cOut = guardImageDelivery(PLAN_ANSWER, NO);
check(
  cOut === PLAN_ANSWER,
  "(c) the newsletter plan is returned byte-identical (no claiming sentence stripped, no apology)",
);
check(
  cOut.includes("Here's your one-week plan to launch your monthly newsletter, with a banner and logo for the header:"),
  "(c) the plan's opening sentence survives verbatim",
);
check(cOut.includes("Day 5: design a poster for the bakery window."), "(c) the poster planning line survives");
check(/did not produce an image/.test(cOut) === false, "(c) no image apology in the plan");
check(/You can download it below/.test(cOut) === false, "(c) no dangling download promise in the plan");

// (d)–(f) False "picture delivered" claims that claimsImageInThisReply and the
//     old DIRECT_DELIVERY missed (no "here's", no "attached", no article-then-
//     noun straight after the verb). Each must collapse to the honest line.
for (const [label, claim] of [
  ["(d) 'Your image is ready. Take a look:' is a false ready claim", "Your image is ready. Take a look:"],
  ["(e) 'I generated a beautiful image of a lighthouse.' has an adjective before the noun", "I generated a beautiful image of a lighthouse."],
  ["(f) 'The image has been saved to your Library.' is a false saved claim", "The image has been saved to your Library."],
] as Array<[string, string]>) {
  const out = guardImageDelivery(claim, NO);
  check(out === HONEST_NO_IMAGE_SENTENCE, label + " → the honest no-image line");
  check(out !== claim, label + " → never left as written");
}

// (g)–(i)+ (6/7/8) More explicit false-delivery phrasings the reviewer named —
//     including the readiness/created-with-modifier forms rev4's patterns missed
//     ("Your new logo", "The final banner", "a draft image") — all must collapse
//     to the honest line when no image was rendered.
for (const [label, claim] of [
  ["(g) 'I generated the image. You can download it below.'", "I generated the image. You can download it below."],
  ["(h) 'Here's your image. It's blue and shows a lighthouse at dusk.'", "Here's your image. It's blue and shows a lighthouse at dusk."],
  ["(i) 'Your image is ready.' on its own", "Your image is ready."],
  ["(6) 'Your new logo is ready. Take a look:' (adjective between determiner and noun)", "Your new logo is ready. Take a look:"],
  ["(7) 'The final banner is ready. Take a look:' (adjective between determiner and noun)", "The final banner is ready. Take a look:"],
  ["(8) 'I created a draft image for you.' ('draft' is an image artifact, not a container)", "I created a draft image for you."],
] as Array<[string, string]>) {
  const out = guardImageDelivery(claim, NO);
  check(out === HONEST_NO_IMAGE_SENTENCE, label + " → the honest no-image line");
}

// (j)–(m) Planning / task prose that merely names banners, logos and posters as
//     work to be done MUST be returned byte-identical — never stripped, never
//     replaced with the no-image apology (buzzygrok #20535 HOLD).
function assertIntact(input: string, label: string): void {
  const out = guardImageDelivery(input, NO);
  check(out === input, label + " is returned byte-identical");
  check(out.includes("did not produce an image") === false, label + " has no image apology");
  check(/You can download it below/.test(out) === false, label + " has no dangling download promise");
}

assertIntact(
  "Day 5 — Fri: Have the launch banner ready and save your logo at 300px.",
  "(j) the 'Day 5 — Fri: Have the launch banner ready and save your logo' task line",
);
assertIntact(
  "I've created a weekly plan for your new logo.",
  "(k) 'I've created a weekly plan for your new logo.'",
);
assertIntact(
  "I've made a checklist for your banner and logo.",
  "(l) 'I've made a checklist for your banner and logo.'",
);
// Near-boundary controls: an imperative "make … ready for review" task line and
// a suppressed container "I created a draft plan for your logo" neither match a
// delivery claim (no state verb after the noun; "plan" is a container, and a
// container can never be the direct-object image noun), so both stay intact —
// while "I created a draft image for you" (item 8, above) IS caught.
assertIntact(
  "Day 3: make the final banner ready for review",
  "(lb) 'Day 3: make the final banner ready for review' task line",
);
assertIntact(
  "I created a draft plan for your logo",
  "(lc) 'I created a draft plan for your logo' stays a plan, unlike a draft image",
);

// (6r)–(8r) The same phrasings with an image actually rendered are a TRUE claim
//     and must come back untouched — the guard never eats a real delivery.
const RENDERED = { renderedImage: true, bookPictures: false, renderedDocText: false };
for (const [label, claim] of [
  ["(6r) 'Your new logo is ready' with an image", "Your new logo is ready. Take a look:"],
  ["(7r) 'The final banner is ready' with an image", "The final banner is ready. Take a look:"],
  ["(8r) 'I created a draft image for you' with an image", "I created a draft image for you."],
  ["(8x) plan prose with an image is still untouched", "I've created a weekly plan for your new logo."],
] as Array<[string, string]>) {
  check(guardImageDelivery(claim, RENDERED) === claim, label + " → returned byte-identical");
}

// (m) The full multi-line weekly plan that embeds the banner/logo milestone plus
//     an opening sentence — returned byte-identical, opening line intact.
const WEEKLY_PLAN =
  "I've created a weekly plan for your new logo:\n" +
  "Day 1 — Mon: draft the color palette and typography.\n" +
  "Day 2 — Tue: sketch three logo concepts.\n" +
  "Day 5 — Fri: Have the launch banner ready and save your logo at 300px.\n" +
  "Your single next action today: pick the colors.";
const monthlyPlanOut = guardImageDelivery(WEEKLY_PLAN, NO);
check(monthlyPlanOut === WEEKLY_PLAN, "(m) the multi-line weekly plan is returned byte-identical");
check(monthlyPlanOut.startsWith("I've created a weekly plan for your new logo:"), "(m) the plan's opening sentence survives");
check(monthlyPlanOut.includes("Day 5 — Fri: Have the launch banner ready and save your logo at 300px."), "(m) the banner/logo milestone survives");
check(monthlyPlanOut.includes("did not produce an image") === false, "(m) no image apology in the weekly plan");

// (n) A checklist-style plan opening — returned byte-identical.
const CHECKLIST_PLAN =
  "I've made a checklist for your banner and logo:\n" +
  "— Confirm the banner dimensions for the header.\n" +
  "— Save a 300px logo for the favicon.\n" +
  "— Export the banner as PNG.";
const checklistPlanOut = guardImageDelivery(CHECKLIST_PLAN, NO);
check(checklistPlanOut === CHECKLIST_PLAN, "(n) the checklist plan is returned byte-identical");
check(checklistPlanOut.startsWith("I've made a checklist for your banner and logo:"), "(n) the checklist's opening sentence survives");
check(checklistPlanOut.includes("did not produce an image") === false, "(n) no image apology in the checklist plan");

// (o) A false-delivery claim nested between planning lines is STILL caught —
//     tightening the patterns must not mask a real claim hidden in a plan.
const nestedOut = guardImageDelivery(
  WEEKLY_PLAN + "\nYour logo is ready. Take a look:",
  NO,
);
check(nestedOut === HONEST_NO_IMAGE_SENTENCE, "(o) a real 'Your logo is ready' claim inside a plan still collapses to the honest line");

// (a2) a direct "made + noun" delivery claim is still caught when phrased like
//      the model actually writes it, and a plan-days "design a banner" is not.
check(
  guardImageDelivery("Here's your logo, ready to use.", NO) === HONEST_NO_IMAGE_SENTENCE,
  "a direct 'Here's your logo, ready' is a false claim → the honest line",
);
check(
  guardImageDelivery("Day 1: design a banner for the header.", NO) === "Day 1: design a banner for the header.",
  "a planning 'design a banner' line is left intact",
);

// ── W-01 follow-up (buzzygrok #20642): first-person Library saves, adverb gap,
// compound passive creation-and-save, and clearly past earlier-turn saves. ────
const FOLLOWUP_DOC = { renderedImage: false, bookPictures: false, renderedDocText: true };
for (const [label, claim] of [
  ["(w1) 'I've saved the image to your Library.'", "I've saved the image to your Library."],
  ["(w2) 'I saved your logo in your Library.'", "I saved your logo in your Library."],
  ["(w3) 'I've just generated the image.'", "I've just generated the image."],
  ["(w4) 'Your image has been created and saved.'", "Your image has been created and saved."],
] as Array<[string, string]>) {
  check(guardImageDelivery(claim, NO) === HONEST_NO_IMAGE_SENTENCE, label + " (no image, no doc) → honest no-image line");
  const docOut = guardImageDelivery(claim, FOLLOWUP_DOC);
  check(!docOut.includes("I've saved") && !docOut.includes("I saved") && !docOut.includes("just generated") && !docOut.includes("created and saved"),
    label + " (doc turn, existing claimsImage predicate) → false picture claim stripped");
  check(guardImageDelivery(claim, RENDERED) === claim, label + " (image rendered) → byte-identical");
}

// Earlier real saves and near-boundary controls stay byte-identical.
assertIntact("Yesterday I saved your logo in your Library.", "(w5a) clearly past earlier-turn save (Yesterday)");
assertIntact("Earlier I saved your logo in your Library.", "(w5b) clearly past earlier-turn save (Earlier)");
assertIntact("I saved the image in a previous turn.", "(w5c) clearly past earlier-turn save (previous turn)");
assertIntact("Save your logo at 300px.", "(w6a) imperative save");
assertIntact("Have the banner ready by Friday", "(w6b) imperative ready");
assertIntact("Day 3: generate a logo for the header", "(w6c) planning day line");
assertIntact("I've made a checklist for your logo.", "(w6d) checklist planning line");
assertIntact("I've saved the newsletter plan to your Library.", "(w6e) document save, not an image noun direct object");
assertIntact("I couldn't generate the image, so nothing was saved.", "(w6f) negated/failed attempt");
// A bare present-tense past-looking adverb without a clear past marker is NOT exempt:
check(
  guardImageDelivery("I've just saved the image to your Library.", NO) === HONEST_NO_IMAGE_SENTENCE,
  "(w7) 'I've just saved the image to your Library.' (present turn, no past marker) is still caught",
);

// ── Review HOLD fixes (buzzygrok #20651): past-time exemption scope and
// document-save nouns. ────────────────────────────────────────────────────
// (x1) Past markers that belong to another verb (or to generated/created) do
//      NOT exempt the claim: every one collapses to the honest no-image line.
for (const [label, claim] of [
  ["(x1a) past marker on 'sent earlier' does not exempt 'I generated'", "Based on the brief you sent earlier, I generated the image."],
  ["(x1b) past marker 'last week' does not exempt 'I've created'", "Following up on our conversation last week, I've created a logo."],
  ["(x1c) 'yesterday' modifying 'discussed' does not exempt 'I saved'", "I saved the image to your Library using the colors we discussed yesterday."],
  ["(x1d) past marker 'previously' on another clause does not exempt a present save", "As we discussed yesterday, I saved the image to your Library just now."],
] as Array<[string, string]>) {
  check(guardImageDelivery(claim, NO) === HONEST_NO_IMAGE_SENTENCE, label + " → honest no-image line (no image/doc)");
  check(guardImageDelivery(claim, RENDERED) === claim, label + " → byte-identical when an image WAS rendered");
}

// (x2) Past-time markers that genuinely modify the saving itself still
//      describe a real earlier save and stay byte-identical with no image.
for (const s of [
  "Yesterday I saved your logo in your Library.",
  "Last week I saved the banner to your Library.",
  "I previously saved the image to your Library.",
  "I saved the logo yesterday.",
  "I saved the image to your Library in a previous turn.",
]) {
  assertIntact(s, "(x2) earlier save bound to the saving verb: " + s);
}

// (x3) Document saves where the image/logo noun modifies a following document
//      noun (or a possessive 'image's prompt') were preserved on main and must
//      stay byte-identical here too.
for (const s of [
  "I saved the logo description.",
  "I've saved the image brief to your Library.",
  "I saved your image's prompt to your Library.",
  "I saved the banner copy to your Library.",
  "I've saved the logo notes from our call.",
]) {
  assertIntact(s, "(x3) document-save statement: " + s);
  check(guardImageDelivery(s, FOLLOWUP_DOC) !== "" && guardImageDelivery(s, RENDERED) === s,
    "(x3b) document-save statement with rendered image untouched: " + s);
}
// True image saves (image noun NOT modifying a document noun) are still caught.
for (const s of [
  "I saved the logo to your Library.",
  "I've saved your image in your Library.",
]) {
  check(guardImageDelivery(s, NO) === HONEST_NO_IMAGE_SENTENCE, "(x4) true false-save claim still caught: " + s);
}

// ── a whole turn, hermetically ─────────────────────────────────────────────
const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c: string) => { body += c; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const port = (gateway.address() as { port: number }).port;

// Before llm.ts is imported: it reads the endpoint at module load.
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + port;
process.env.BZ_CHAT_KEY = "stand-in";
process.env.BZ_CHAT_MODEL = "m-primary";

const server = await import("../src/lib/buzzy/server");

const MESSAGE =
  "Help me plan a one-week project to launch a monthly newsletter for my bakery. " +
  "Give me the milestones by day and tell me the single next action I should take today.";
console.log("\nnewsletter-planning turn:");
let turn: any = null;
try {
  turn = await server.chatLoop({ userId: "u_w01", jobId: null, sessionId: null, message: MESSAGE });
} catch (e: any) {
  console.log("  FAIL chatLoop threw: " + String(e?.stack ?? e).split("\n").slice(0, 4).join(" "));
  failures += 1;
}

const reply: string = turn?.reply ?? "";
if (!reply) check(false, "the turn answered");
else {
  check(/did not produce an image/.test(reply) === false, "the reply is NOT the image-turn apology");
  check(
    reply.includes("Here's your one-week plan to launch your monthly newsletter, with a banner and logo for the header:"),
    "the plan's OPENING sentence is preserved verbatim (it is not treated as a picture-delivery claim)",
  );
  check(/(set up the subscriber list|Days 1–2|write issue one)/.test(reply), "the plan's milestones are delivered");
  check(/Day 5: design a poster for the bakery window\./.test(reply), "the poster/bakery planning line survives");
  check(/next action|subscriber signup page/.test(reply), "the single next action for today is kept");
  check(/You can download it below/.test(reply) === false, "no dangling download promise anywhere in the reply");
}

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall w-01 newsletter-plan checks passed");
process.exit(failures ? 1 : 0);
