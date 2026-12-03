/**
 * A placeholder names the missing fact — never an example of it (#199).
 *
 * QA of #566 (buzzygrok, 2026-12-02) found the customer-proposal payment
 * schedule came back as a bracket plus an "e.g." pair of percentages. The
 * numbers were an illustration, but inside the brackets they read to the
 * client as agreed terms. Two halves, both asserted here:
 *   1. the starter prompt forbids an example inside a placeholder;
 *   2. `withoutPlaceholderExamples` removes one deterministically from the
 *      reply and from document content before anyone sees it.
 *
 *   npx tsx scripts/test-placeholder-examples.ts
 */
import { readFileSync } from "node:fs";
import { withoutPlaceholderExamples } from "../src/lib/buzzy/placeholderText";
import { documentToMarkdown, renderDocument } from "../src/lib/buzzy/artifact";
import { starterRulesBlock } from "../src/lib/buzzy/starters";

let fail = 0;
const check = (ok: boolean, what: string) => {
  console.log((ok ? "  ok   " : "  FAIL ") + what);
  if (!ok) fail += 1;
};

// ── the stripper ──────────────────────────────────────────────────────────
const qa = "Payment schedule: [Payment schedule details, e.g., 50% deposit, 50% on completion] as agreed.";
const cleaned = withoutPlaceholderExamples(qa);
check(cleaned === "Payment schedule: [Payment schedule details] as agreed.",
  "the QA shape collapses to the field name alone");
check(!/\d+%/.test(cleaned), "no percentage survives inside the placeholder");

check(
  withoutPlaceholderExamples("[Start date (e.g., 6 January)]") === "[Start date]",
  "a parenthesised example inside the brackets is removed",
);
check(
  withoutPlaceholderExamples("[Deposit — e.g. half up front]") === "[Deposit]",
  "an em-dash example inside the brackets is removed",
);
check(
  withoutPlaceholderExamples("[Budget: for example 5k] [Scope, such as fencing]") === "[Budget] [Scope]",
  "several placeholders on one line are each cleaned",
);
check(
  withoutPlaceholderExamples("We ask for a deposit, e.g. half up front.") === "We ask for a deposit, e.g. half up front.",
  "an example in ordinary prose is the writer's own words and is left alone",
);
check(
  withoutPlaceholderExamples("[Amount] and [Payment schedule]") === "[Amount] and [Payment schedule]",
  "a placeholder that names the fact is untouched",
);
check(withoutPlaceholderExamples("") === "", "empty text is safe");

// ── the document path (both the .docx and its text form) ──────────────────
const content = {
  title: "Proposal",
  sections: [
    { heading: "Terms", paragraphs: ["[Payment schedule details, e.g., 50% deposit, 50% on completion]"] },
  ],
};
const md = documentToMarkdown(content);
check(md.ok === true, "the document still validates");
const text = md.ok ? md.markdown : "";
check(text.includes("[Payment schedule details]"), "the document text names the missing fact");
check(!/\d+%/.test(text) && !/\be\.g\./i.test(text), "no example survives in the document text");

const rendered = await renderDocument(content);
check(rendered.ok === true && (rendered.bytes?.length ?? 0) > 0, "the .docx renders from the cleaned content");

// ── the prompt half ───────────────────────────────────────────────────────
for (const id of ["customer-proposal", "overdue-reminder", "team-handover"]) {
  const block = starterRulesBlock(id);
  check(/names the missing fact/i.test(block), id + ": a placeholder names the missing fact");
  check(/never put an example/i.test(block), id + ": forbids an example inside a placeholder");
  check(!/\d+%/.test(block), id + ": the rule carries no percentage of its own");
}

// ── the reply path is wired ──────────────────────────────────────────────
const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check(/cleanReply = withoutPlaceholderExamples\(cleanReply\)/.test(server),
  "the settled reply passes through the stripper");

console.log("");
console.log(fail === 0 ? "placeholder-examples: all checks passed" : "placeholder-examples: " + fail + " FAILED");
if (fail > 0) process.exit(1);
