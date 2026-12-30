/**
 * W-01 (#20328) regression sweep: a plan_dates planning turn must never be
 * replaced by the standalone-image apology.
 *
 * Measured failure: "Help me plan a one-week project to launch a monthly
 * newsletter for my bakery…" — plan_dates ran, the model produced milestones
 * by day, and the bubble came back as "I did not produce an image on that
 * turn — nothing was rendered and nothing was saved. Ask me to draw it and I
 * will." The whole plan was thrown away by guardImageDelivery, because a
 * milestone sentence like "Day 5: have the launch banner ready" carries an
 * image noun (banner/logo/poster) plus a claim verb (ready/saved/created),
 * which the loose claimsImage() reads as a false attachment claim — and the
 * no-artifact fallback then replaced the ENTIRE reply.
 *
 * Fix: the server marks a turn where plan_dates succeeded (planDatesRan) and
 * guardImageDelivery treats it as a planning turn — only real attachment
 * claims ("attached … below", "here is your image") are stripped, the plan
 * always survives. Non-planning turns keep the old behaviour byte for byte.
 *
 * Run: npx tsx scripts/test-sweep-w01-plan-dates.ts
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claimsImage, guardImageDelivery } from "../src/lib/buzzy/artReply";

const here = dirname(fileURLToPath(import.meta.url));
const APOLOGY = "I did not produce an image on that turn";

let failures = 0;
function expect(label: string, actual: boolean, want: boolean) {
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${actual}, want ${want}`);
  }
}

// A realistic plan_dates turn reply: milestones by day + a next action. The
// picture-ish deliverables are FUTURE work named in milestone steps.
const PLAN_REPLY = [
  "Here is your one-week newsletter launch plan, with the dates worked out below.",
  "Day 1 — Mon: Define your audience and pick your newsletter platform.",
  "Day 2 — Tue: Draft the welcome email and outline the first issue.",
  "Day 3 — Wed: Create a simple header banner for the newsletter.",
  "Day 4 — Thu: Set up the signup form and connect it to your list.",
  "Day 5 — Fri: Have the launch banner ready and save your logo at 300px.",
  "Day 6 — Sat: Send yourself a test issue and fix any layout bugs.",
  "Day 7 — Sun: Launch — send the first issue and share it with customers.",
  "Your single next action today: write down your three best-selling items so the first issue has something to feature.",
].join("\n");

console.log("the reproduction: a planning reply trips the loose claim detector");
expect("claimsImage() is true on the plan (that is the trap)", claimsImage(PLAN_REPLY), true);
expect(
  "the OLD guard shape (no planningTurn) would replace it with the apology",
  guardImageDelivery(PLAN_REPLY, { renderedImage: false, bookPictures: false, renderedDocText: false }).startsWith(APOLOGY),
  true,
);

console.log("the fix: planningTurn keeps the plan");
const kept = guardImageDelivery(PLAN_REPLY, { renderedImage: false, bookPictures: false, renderedDocText: false, planningTurn: true });
expect("the reply is not the image apology", !kept.startsWith(APOLOGY), true);
expect("every milestone day survives", ["Day 1", "Day 3", "Day 5", "Day 7"].every((d) => kept.includes(d)), true);
expect("the next action survives", kept.includes("next action today"), true);

console.log("the fix still strips a real false attachment claim on a planning turn");
const withLie = guardImageDelivery(
  "Day 1 — Mon: define the audience.\nI have attached the image below for you.\nDay 2 — Tue: draft the welcome email.",
  { renderedImage: false, bookPictures: false, renderedDocText: false, planningTurn: true },
);
expect("the lying sentence is gone", !/attached the image/i.test(withLie), true);
expect("the plan around it survives", withLie.includes("Day 1") && withLie.includes("Day 2"), true);

console.log("non-planning turns are unchanged (guard still lies-proof)");
expect(
  "a plain image lie on a non-plan turn still gets the apology",
  guardImageDelivery("I made a picture for you.", { renderedImage: false, bookPictures: false, renderedDocText: false }).startsWith(APOLOGY),
  true,
);
expect(
  "planningTurn does not rescue a turn that rendered an image claim with renderedImage set (early return)",
  guardImageDelivery("Here is the picture you asked for.", { renderedImage: true, bookPictures: false, renderedDocText: false, planningTurn: true }) === "Here is the picture you asked for.",
  true,
);

console.log("server wiring: plan_dates success marks the turn, and the guard is told");
const server = readFileSync(join(here, "..", "src", "lib", "buzzy", "server.ts"), "utf8");
expect("server declares planDatesRan", /let planDatesRan = false;/.test(server), true);
expect("plan_dates success sets planDatesRan", /planDatesRan = true;\s*\n\s*return \{ message: plan\.text/.test(server), true);
expect("guardImageDelivery is passed planningTurn: planDatesRan", /planningTurn: planDatesRan,/.test(server), true);

if (failures) {
  console.error(`\nFAIL ${failures} assertion(s)`);
  process.exit(1);
}
console.log("\nW-01 plan-dates sweep: all assertions passed");