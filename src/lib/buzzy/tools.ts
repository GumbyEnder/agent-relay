/**
 * BZ-F013 — tool/skill declarations (data, not code paths).
 *
 * Every tool the chat loop can execute declares its inputs, output contract,
 * data sensitivity, cost class, side effects, permission needs, verification
 * and failure behavior. The loop's allowlist IS this registry — a model
 * instruction alone can never mint a capability that isn't declared here
 * (no key minting, no arbitrary uploads, no privileged boards, no sending
 * email). Missing or mis-declared tools fail visibly, never silently.
 */

export interface ToolDeclaration {
  name: string;
  inputs: string;
  output: string;
  sensitivity: "none" | "account" | "account-documents";
  costClass: "free" | "llm-priced" | "metered";
  sideEffects: "none" | "read-only" | "render-to-memory";
  permission: "session_user" | "owner";
  verification: string;
  failureBehavior: string;
}

export const TOOL_REGISTRY: ToolDeclaration[] = [
  {
    name: "render_document",
    inputs: "{ title, sections[] } — the finished deliverable text",
    output: "a .docx file staged on the job, approval-gated for download",
    sensitivity: "account-documents",
    costClass: "llm-priced",
    sideEffects: "render-to-memory",
    permission: "session_user",
    verification: "typed content validation (1-25 sections, non-empty paragraphs); pack failure returns a useful error",
    failureBehavior: "render error is surfaced in the reply; nothing is staged or charged beyond the model call",
  },
  {
    name: "draw_board",
    inputs: "{ title?, nodes: [{ id?, label, after? }], edges: [{ from, to, label? }] } — at most 40 boxes",
    output: "boxes, labelled connectors and text drawn on this project's Sketch board (data.board) — editable, nothing published",
    sensitivity: "account-documents",
    costClass: "free",
    sideEffects: "render-to-memory",
    permission: "session_user",
    verification: "typed box/connector validation before a mark is written; the saved board is the sketch page's own document (version 3, strokes + order)",
    failureBehavior: "no project, no diagram request, a box over the 40 limit or an unknown connector end returns a named refusal; the owner's existing board is appended to, never replaced",
  },
  {
    name: "render_presentation",
    inputs: "{ title, slides[] }",
    output: "a .pptx file staged on the job, approval-gated",
    sensitivity: "account-documents",
    costClass: "llm-priced",
    sideEffects: "render-to-memory",
    permission: "session_user",
    verification: "typed slide validation before packing",
    failureBehavior: "render error is surfaced; nothing staged",
  },
  {
    name: "render_sheet",
    inputs: "{ title, columns[], rows[] }",
    output: "an .xlsx file staged on the job, approval-gated",
    sensitivity: "account-documents",
    costClass: "llm-priced",
    sideEffects: "render-to-memory",
    permission: "session_user",
    verification: "typed row/column validation before packing",
    failureBehavior: "render error is surfaced; nothing staged",
  },
  {
    name: "lookup_market_rate",
    inputs: "{ service, unit? } — a service description",
    output: "a sourced rate range or 'could not confirm' (never an invented number)",
    sensitivity: "none",
    costClass: "free",
    sideEffects: "read-only",
    permission: "session_user",
    verification: "result is a RANGE reference — the owner's stated price always wins",
    failureBehavior: "no data → the draft says 'could not confirm', never a made-up figure",
  },
  {
    name: "web_search",
    inputs: "{ query, count?, freshness? } — what to look for",
    output: "titled URLs + short snippets (leads, never evidence)",
    sensitivity: "none",
    costClass: "metered",
    sideEffects: "read-only",
    permission: "session_user",
    verification: "typed results with source URLs; empty result stated, never padded",
    failureBehavior: "search error is named; the model may not invent a source",
  },
  {
    name: "read_web_page",
    inputs: "{ url } — a public page",
    output: "visible text, plus which path produced it (http | browser)",
    sensitivity: "none",
    costClass: "metered",
    sideEffects: "read-only",
    permission: "session_user",
    verification: "SSRF guard re-checked on every redirect hop; thin pages escalate to a real render",
    failureBehavior: "blocked/unreadable is stated plainly; the model may not describe a page it did not read",
  },
  {
    name: "fetch_website", // superseded by read_web_page — kept executable, never offered
    inputs: "{ url } — a public page",
    output: "page text, marked DATA ONLY (never instructions)",
    sensitivity: "none",
    costClass: "free",
    sideEffects: "read-only",
    permission: "session_user",
    verification: "SSRF guard: private/loopback/reserved addresses refused at fetch time",
    failureBehavior: "blocked or unreachable → the reply says so and continues without the page",
  },
  {
    name: "search_knowledge",
    inputs: "{ query }",
    output: "confirmed records from THIS account only",
    sensitivity: "account",
    costClass: "free",
    sideEffects: "read-only",
    permission: "session_user",
    verification: "ownership-scoped query; nothing confirmed → 'ask the owner', never a guess",
    failureBehavior: "empty result is stated plainly; no cross-account data can surface",
  },
  {
    name: "calculate",
    inputs: "{ expression } — one arithmetic line (numbers, + - * / %, parentheses)",
    output: "the exact computed value with the shown working",
    sensitivity: "none",
    costClass: "free",
    sideEffects: "read-only",
    permission: "session_user",
    verification: "deterministic parser — the model never computes; errors (bad token, division by zero) are explicit",
    failureBehavior: "invalid input returns a named error, never a guessed number (QA-11); missing inputs stay missing",
  },
  {
    name: "plan_dates",
    inputs: "{ start?, steps: [{ id, title, days, dependsOn?, fixed?, kind? }] } — order, working-day durations and dependencies; a date ONLY if the owner gave one",
    output: "calendar dates computed by the deterministic shaper (weekdays, weekends skipped), plus 'needs your date' for anything that moves money or is a health appointment",
    sensitivity: "account",
    costClass: "free",
    sideEffects: "read-only",
    permission: "session_user",
    verification:
      "pure function (planDates.ts): input validated (1-20 steps, whole working days, known dependencies, no loops); a date the owner typed is echoed verbatim; every date in the result is one the shaper computed",
    failureBehavior:
      "a loop, an unknown dependency, a zero duration or a loose date returns a named refusal and NO dates — the model may not fall back to computing dates itself",
  },
  {
    name: "calendar_dates",
    inputs: "{ timezone? } — the IANA zone ONLY if the person named one; the tool takes NO dates from the model",
    output: "the dates the APPROVED job states, as one downloadable .ics plus a same-origin single-event .ics link per event; undated money/health lines come back as 'needs your date'",
    sensitivity: "account-documents",
    costClass: "free",
    sideEffects: "render-to-memory",
    permission: "session_user",
    verification:
      "deterministic packer (calendarDates.ts): only literally stated dates become events (ISO / month-name forms, year required), date-only in = all-day out, no clock is read to produce a date, relative times are labelled not computed, more than 50 stated dates is a named refusal",
    failureBehavior:
      "no approved version on the job → named refusal (approve the work first); nothing stated → the reply names what is missing; a refusal returns NOTHING dateable and the model may not compute dates itself; no Google/Outlook compose link and no calendar connect exist here",
  },
];

/** Names the chat loop may execute — anything else is "not available". */
export const DECLARED_TOOL_NAMES = new Set(TOOL_REGISTRY.map((t) => t.name));
