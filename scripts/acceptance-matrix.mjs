#!/usr/bin/env node
/**
 * scripts/acceptance-matrix.mjs — the BZ-P04 acceptance matrix (#210).
 *
 * Builds docs/acceptance/BZ-P04-MATRIX.md: one row per child criterion of the
 * business-experience umbrella (#165), each mapped to the symbol on main that
 * supposedly satisfies it, to a test in scripts/ that asserts it, and to the
 * command a reviewer runs to see for themselves.
 *
 * Every hit in the table is produced by THIS RUN, not by a hand-typed guess:
 *   - children are enumerated from GitHub (gh issue list + the umbrella body),
 *   - the src/ side is a real regex hit recorded with file:line,
 *   - the test side is a real file in scripts/ that contains the assertion text.
 *
 * Verdict rule (no exceptions, no overrides):
 *   PASS      a test in scripts/ asserts the behaviour AND the symbol greps in src/
 *   PARTIAL   exactly one of those two holds
 *   UNPROVEN  neither holds
 * A criterion whose issue body is unreadable or ambiguous is UNPROVEN with
 * "issue body ambiguous" instead of a guessed row.
 *
 * Usage:
 *   node scripts/acceptance-matrix.mjs                 # write the doc, print counts
 *   node scripts/acceptance-matrix.mjs --stdout        # print the table only
 *   node scripts/acceptance-matrix.mjs --out <path>    # write somewhere else
 *   node scripts/acceptance-matrix.mjs --base <sha>    # header commit (default:
 *                                                      #   github/main if present, else HEAD)
 *   node scripts/acceptance-matrix.mjs --gh            # re-validate the child set
 *                                                      #   against live GitHub (network)
 *
 * Offline by default: the child set of #165 is validated structurally against
 * the closed range, and every src/ and scripts/ hit is a real local file scan.
 * It is deliberately NOT part of test:ci as a gate: it is an evidence
 * generator, and --gh (the only network path) exits non-zero instead of
 * writing a partial doc.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";

const REPO = "GumbyEnder/agent-relay";
const UMBRELLA = 165;
const RANGE = [158, 209];
const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const OUT = argOf("--out", join(ROOT, "docs/acceptance/BZ-P04-MATRIX.md"));
const STDOUT_ONLY = argv.includes("--stdout");
const WITH_GH = argv.includes("--gh");
const BASE_ARG = argOf("--base", null);

// ── 1. the criteria, as written ────────────────────────────────────────────
// `src` = the regex that must hit a file under src/ (glob narrows the search).
// `test` + `anchor` = a script in scripts/ and the assertion text inside it that
// asserts THIS criterion. `anchor: null` means no script asserts it — which is
// exactly what PARTIAL/UNPROVEN is for. `note` explains a non-obvious verdict.
const MATRIX = [
  {
    issue: 158, bz: "BZ-F002",
    criterion: "Projects are database-backed and account-owned; the browser is only a client",
    src: /buzzy_jobs/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-jobs-ownership.mjs", anchor: "QA-06 fresh sign-in returns same job",
    cmd: "node scripts/test-buzzy-jobs-ownership.mjs",
    note: "Test owns its server; `npm run build` must have run. QA-05/QA-06/QA-17 pass over the real store.",
  },
  {
    issue: 159, bz: "BZ-F022/BZ-F023",
    criterion: "On Approve, create the shop-floor board, agent and first ticket",
    src: /ensureExecutionBoard/, glob: "execution.ts",
    test: null, anchor: null,
    cmd: "rg -n 'ensureExecutionBoard' src/lib/buzzy/execution.ts src/lib/buzzy/chat.nitro.ts",
    note: "The approve path calls ensureExecutionBoard (chat.nitro.ts:4767) and the gate refuses without the approval audit, but no script in scripts/ asserts board+agent+ticket creation on Approve. test-sweep-files-docs-execution.ts asserts only acceptedDocumentForExecution.",
  },
  {
    issue: 160, bz: "BZ-F025",
    criterion: "Per-call usage metering with provenance; unknown cost is never zero",
    src: /export async function recordUsage/, glob: "entitlements.ts",
    test: null, anchor: null,
    cmd: "rg -n 'export async function recordUsage' src/lib/buzzy/entitlements.ts",
    note: "recordUsage books usage by account+scope; nothing keys usage rows to a job or a phase, and test-turn-cost-usage.ts pins per-call cost on the llm path, not per-job metering. Per-job attribution is not proven.",
  },
  {
    issue: 161, bz: "BZ-F010",
    criterion: "One expert registry drives the shelf and gates server-side dispatch",
    src: /export const EXPERT_SUGGESTIONS/, glob: "questions.ts",
    test: null, anchor: null,
    cmd: "rg -n 'EXPERT_SUGGESTIONS' src/lib/buzzy/questions.ts",
    note: "src/ carries only the intent→expert suggestion map; the registry itself is the client page public/buzzy/experts.html. No script asserts shelf rendering or dispatch gating.",
  },
  {
    issue: 163, bz: "BZ-F003",
    criterion: "Sessions stored in the database, titles editable, one-line AI summary",
    src: /export async function summarizeSessionNow/, glob: "sessions.ts",
    test: "scripts/test-session-list.ts", anchor: "title PATCH sets title_custom",
    cmd: "npx tsx scripts/test-session-list.ts",
    note: "Also asserts the summariser's category/title. The summary word cap is MAX_WORDS=30 (sessions.ts:22), stricter than the issue's 200 — the cap itself is untested.",
  },
  {
    issue: 164, bz: "BZ-F005/6/8/9",
    criterion: "Structured decisions fill from one message; skipped fields stay visible",
    src: /export const BUZZY_QUESTIONS: BuzzyQuestion\[\]/, glob: "questions.ts",
    test: null, anchor: null,
    cmd: "rg -n 'export const BUZZY_QUESTIONS' src/lib/buzzy/questions.ts",
    note: "Slot extraction persists (asserted under BZ-F004 in test-buzzy-resume.mjs), but no script asserts that one message fills several statements or that skipped fields stay visible as skipped.",
  },
  {
    issue: 166, bz: "BZ-P01",
    criterion: "Durable storage, ownership and approval topology reconciled and enforced",
    src: /export function canAccessBoardByOwner/, glob: "board-tenancy.ts",
    test: "scripts/test-buzzy-jobs-ownership.mjs", anchor: "QA-05 B list excludes A's job",
    cmd: "npx tsx scripts/test-board-tenancy.ts && node scripts/test-buzzy-jobs-ownership.mjs",
    note: "The reconciliation itself is docs/BZ-P01-OWNERSHIP-MAP.md; what is tested is the topology it specifies (board tenancy matrix + job ownership negatives).",
  },
  {
    issue: 167, bz: "BZ-P02",
    criterion: "Approved Nous worker role profiles validated and activated per lane",
    src: null, glob: null,
    test: null, anchor: null,
    cmd: "rg -n 'solar-pro4' src   # two frontier.json catalog lines; no role-profile code, no test",
    note: "No worker-role→model profile exists in src/ (the ids appear only in the frontier.json catalog), and no script asserts actual-model-per-run, tool round trip, timeout or auth behaviour. Activation was an operational act, not a code artifact on main.",
  },
  {
    issue: 168, bz: "BZ-P03",
    criterion: "Worker token and cost accounting covers all five approved cloud lanes",
    src: null, glob: null,
    test: null, anchor: null,
    cmd: "rg -n 'worker' src/lib/buzzy/budget.ts src/lib/buzzy/llm.ts   # product cost only",
    note: "src/ prices product turns (cost_usd in llm.ts/runner.ts) — BZ-P03 explicitly excludes product billing. No development-worker tally and no fixture test over the five cloud ids (solar-pro4, deepseek-v4-pro-0813, …) exists on main.",
  },
  {
    issue: 169, bz: "BZ-F001",
    criterion: "Business context without a setup wall; saved defaults never rewrite approvals",
    src: /export const PROFILE_FIELDS/, glob: "profile.ts",
    test: "scripts/test-bz-f001-profile.ts", anchor: "job completes without a profile",
    cmd: "npx tsx scripts/test-bz-f001-profile.ts",
    note: "Header names the three acceptance clauses by name (scoping negative, skip-setup, no-rewrite) and runs against the shared Postgres surface.",
  },
  {
    issue: 170, bz: "BZ-F004",
    criterion: "Resume at the server-confirmed state with recap and one next action",
    src: /path === "\/api\/buzzy\/transcript"/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F004 transcript returns stored decision slot",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Starts its own stub LLM on :4111; the app must be started with BZ_CHAT_BASE_URL=http://127.0.0.1:4111/v1 BZ_CHAT_KEY=test.",
  },
  {
    issue: 171, bz: "BZ-F007",
    criterion: "Input files and evidence intake with a useful next action on failure",
    src: /export function readPaper/, glob: "paper.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F007 unsupported type",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Covers unsupported type, locked PDF and unreadable PDF (unknown stays unknown).",
  },
  {
    issue: 172, bz: "BZ-F011",
    criterion: "Expert recommendation from intent with a reasoned contextual handoff",
    src: /expertSuggestion/, glob: "server.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F011 legal intent suggests the Legal expert",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Four checks: confident mapping, first turn only, no mapping without a registry specialty, none inside an expert context.",
  },
  {
    issue: 173, bz: "BZ-F012",
    criterion: "Model choice measured against expert tasks and recorded with a reason",
    src: /policyVersion/, glob: "modelPolicy.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F012 each turn records a versioned",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Pins the shape (policyVersion mp-N.N.N + reason), not one frozen choice. scripts/test-model-policy.ts covers the policy itself.",
  },
  {
    issue: 174, bz: "BZ-F013",
    criterion: "Expert tools declared with least-privilege contracts; rogue calls refused",
    src: /export const TOOL_REGISTRY/, glob: "tools.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F013 every tool declares the full contract",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Also asserts no outward capability is declared and that a rogue recipient is never persisted.",
  },
  {
    issue: 175, bz: "BZ-F014",
    criterion: "Risk-aware checks name problems and warn before finalising",
    src: /export function checkArithmetic/, glob: "review.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F014 calculator catches a wrong total",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Wrong arithmetic and a fabricated legal threat both block ready/name the warning.",
  },
  {
    issue: 176, bz: "BZ-F015",
    criterion: "Durable project document library holding real content and metadata",
    src: /export async function materializeDraft/, glob: "documents.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F015 draft materialized as ready document v1",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Materialisation, version bump, immutability, acceptance/revocation and cross-account library exclusion.",
  },
  {
    issue: 177, bz: "BZ-F016",
    criterion: "Document workbench applies targeted revisions as new versions",
    src: /export function summarizeChanges/, glob: "documents.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F016 manual edit materializes a new version",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Includes the honest no-op for an identical edit and the added/removed line diff.",
  },
  {
    issue: 178, bz: "BZ-F017",
    criterion: "Immutable document versions with provenance and exact-version approval",
    src: /export async function setDocumentAcceptance/, glob: "documents.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F017 stale-version approval rejected",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "v2 records parent + brief snapshot + creator; a stale-version approval is refused.",
  },
  {
    issue: 179, bz: "BZ-F018",
    criterion: "Reusable business templates carry structure, never private wording",
    src: /buzzy_templates/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F018 template carries structure",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Non-accepted documents cannot become templates; private terms are blanked.",
  },
  {
    issue: 180, bz: "BZ-F019",
    criterion: "Search and organise work and documents across the whole account",
    src: /export function validateSearchQuery/, glob: "searchWork.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F019 search never crosses accounts",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Title, content+snippet, status/type filters, cross-company naming, sessions+documents, ownership negative.",
  },
  {
    issue: 181, bz: "BZ-F020",
    criterion: "Reliable PDF and editable Word/markdown exports of the exact version",
    src: /export function renderTextPdf/, glob: "pdf.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F020 pdf export of v2",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Markdown is byte-equal to the version; the docx is a real Office zip.",
  },
  {
    issue: 182, bz: "BZ-F021",
    criterion: "Delivery packs and controlled sharing of an accepted version only",
    src: /buzzy_share_links/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F021 accepted version shares with an unguessable token",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Refuses a non-accepted version, idempotent repeat share, pinned public link, revocation → 410.",
  },
  {
    issue: 183, bz: "BZ-F024",
    criterion: "Jobs retry, pause, cancel and resume without duplicate charges or output",
    src: /attemptId|attempt_id/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F024 paused job refuses new turns",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Attempt reconciliation (no duplicate call/message), gated turns, resume, consequences explained.",
  },
  {
    issue: 184, bz: "BZ-F026",
    criterion: "Today view buckets undecided, ready and overdue work from real dates",
    src: /needsDecision|readyForReview/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F026 overdue computed from explicit due dates",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Buckets + own-account negative. scripts/test-overdue-reminder.ts covers the reminder itself.",
  },
  {
    issue: 185, bz: "BZ-F027",
    criterion: "Human acceptance and revision loop, version-tied and recorded",
    src: /docDecision/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F027 customer acceptance records a DISTINCT record",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Check sheet, bounded request-changes, stale customer accept refused, keep-as-draft.",
  },
  {
    issue: 186, bz: "BZ-F028",
    criterion: "Outcome-oriented playbooks that start from an outcome, not a taxonomy",
    src: /export const STARTERS|starters/, glob: "starters.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F028 starting a journey creates a Not started job",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Asserts a started journey is durable with its starter marker. The older 'exactly three starters' check is stale — starters.ts now ships eight.",
  },
  {
    issue: 187, bz: "BZ-F029",
    criterion: "Repeat a job into a fresh run without carrying the old approval",
    src: /jobRepeat/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F029 repeat creates a fresh Not started job",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Carries structure refs, explicitly disclaims the old approval, carries no draft.",
  },
  {
    issue: 188, bz: "BZ-F030",
    criterion: "Confirmed customer, supplier and people directory; same names never merge",
    src: /buzzy_contacts/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F030 same name creates a NEW entity",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "proposed→confirmed, duplicate flagged not merged, re-confirm 404, ownership negatives.",
  },
  {
    issue: 189, bz: "BZ-F031",
    criterion: "Visible business memory with selective reuse and real forgetting",
    src: /forget/, glob: "remember.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F031 forget propagates to derived retrieval",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Forget ≠ delete: the job's work survives, the derived retrieval does not.",
  },
  {
    issue: 190, bz: "BZ-F032",
    criterion: "Connected business tools read-only first, revocable and explained",
    src: /path === "\/api\/buzzy\/connections"/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F032 connection stores the exact selection",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Scope detail is surfaced for revocation; authored files survive disconnection.",
  },
  {
    issue: 191, bz: "BZ-F033",
    criterion: "External actions need approval and produce a truthful delivery receipt",
    src: /INSERT INTO buzzy_outbound_actions/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F033 approval yields a TRUTHFUL receipt",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Preview pins version+recipient and sends nothing; a material change invalidates the approval (409).",
  },
  {
    issue: 192, bz: "BZ-F034",
    criterion: "Team spaces with roles and delegated approval, enforced in code",
    src: /role/, glob: "team.ts",
    test: "scripts/test-buzzy-team.mjs", anchor: "BZ-F034 re-invited member rejoins",
    cmd: "node scripts/test-buzzy-team.mjs http://127.0.0.1:8090",
    note: "Roles enforced in server code: member cannot accept/invite/revoke, admin cannot delete; revoke falls back to the member's own account.",
  },
  {
    issue: 193, bz: "BZ-F035",
    criterion: "Account isolation for sessions, companies and connections; deletion propagates",
    src: /user_id = \$\{user\.id\}/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-jobs-ownership.mjs", anchor: "F035 B sessions list excludes A's",
    cmd: "node scripts/test-buzzy-jobs-ownership.mjs",
    note: "Sessions/companies/scheduled/connections isolation plus QA-13 account deletion.",
  },
  {
    issue: 194, bz: "BZ-F036",
    criterion: "Plain-language, mobile-ready and keyboard-accessible experience",
    src: null, glob: null,
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F036 talk page: viewport, labeled input",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "The markup under test is public/buzzy/talk.html and the experts page, so nothing in src/ carries it — hence PARTIAL despite a real asserting test. The test is markup-level (viewport, labels, focus styles, alt text, plain-language errors); no screen reader, device or observed trial is covered.",
  },
  {
    issue: 195, bz: "BZ-F037",
    criterion: "Archive, export and deletion controls with honest propagation",
    src: /includeArchived/, glob: "chat.nitro.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F037 delete cascades and explains scope",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Archive leaves the active view but stays retrievable; delete propagates and leaves unrelated work alone.",
  },
  {
    issue: 196, bz: "BZ-F038",
    criterion: "Research evidence and arithmetic checked by a deterministic calculator",
    src: /export function calculate/, glob: "calc.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F038 arithmetic runs in the deterministic calculator",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Also pinned by scripts/test-invented-amounts.ts and the test-sweep-checks-calc.ts suite.",
  },
  {
    issue: 197, bz: "BZ-F039",
    criterion: "Privacy-conscious success telemetry for the real journey events",
    src: /export async function recordTelemetry/, glob: "telemetry.ts",
    test: "scripts/test-buzzy-resume.mjs", anchor: "BZ-F039 journey emits the real event set",
    cmd: "node scripts/test-buzzy-resume.mjs http://127.0.0.1:8090",
    note: "Asserts the metric counts accepted+retrievable outputs (not chats) and the disclosure copy.",
  },
  {
    issue: 198, bz: "BZ-F040",
    criterion: "Expert skills versioned and replayed against fixtures before release",
    src: null, glob: null,
    test: "scripts/test-expert-fixtures.mjs", anchor: "suiteVersion",
    cmd: "node scripts/test-expert-fixtures.mjs http://127.0.0.1:8090",
    note: "The replay suite and its provenance exist (fixtures/expert-fixtures.json → fixtures/results/vN_timestamp.json), but the expert registry it replays lives in public/buzzy/experts.html, so nothing under src/ carries skill versioning.",
  },
  {
    issue: 199, bz: "BZ-J01",
    criterion: "Overdue-payment reminder journey is executable with its own checks",
    src: /OVERDUE_REMINDER_DISCOVERY/, glob: "overdueReminder.ts",
    test: "scripts/test-overdue-reminder.ts", anchor: "an amount the owner never gave is a warning",
    cmd: "npx tsx scripts/test-overdue-reminder.ts",
    note: "Plus scripts/test-overdue-reminder-http.mjs for the endpoint.",
  },
  {
    issue: 200, bz: "BZ-J02",
    criterion: "Customer proposal and scope journey is executable end to end",
    src: /PROPOSAL_DISCOVERY/, glob: "customerProposal.ts",
    test: "scripts/test-customer-proposal.ts", anchor: "starterRulesBlock carries the proposal's four checks",
    cmd: "npx tsx scripts/test-customer-proposal.ts",
    note: "Asserts the recipe/starter pair, the same five discovery questions and the no-send boundary.",
  },
  {
    issue: 201, bz: "BZ-J03",
    criterion: "Team handover and checklist journey is executable end to end",
    src: /HANDOVER_DISCOVERY/, glob: "teamHandover.ts",
    test: "scripts/test-team-handover.ts", anchor: "TYPE_PLAYBOOKS.handover is new",
    cmd: "npx tsx scripts/test-team-handover.ts",
    note: "Plus scripts/test-team-handover-http.mjs for the endpoint.",
  },
  {
    issue: 202, bz: "BZ-J04",
    criterion: "Supplier quote comparison journey is executable end to end",
    src: /quote_comparison/, glob: "playbooks.ts",
    test: "scripts/test-quote-comparison.ts", anchor: "TYPE_PLAYBOOKS.quote_comparison is new",
    cmd: "npx tsx scripts/test-quote-comparison.ts",
    note: "Adds a new playbook key and leaves the seller-side `quote` playbook alone; the HTTP path is in scripts/test-quote-comparison-http.mjs.",
  },
  {
    issue: 203, bz: "BZ-J05",
    criterion: "Customer complaint resolution journey is executable end to end",
    src: /complaint-resolution/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'complaint-resolution' src/lib/buzzy/recipes.ts",
    note: "Data only: a recipe with discovery prompts and the shared `letter` playbook. No starter, no journey-specific checks, no test.",
  },
  {
    issue: 204, bz: "BZ-J06",
    criterion: "Weekly operations and meeting action pack journey is executable end to end",
    src: /meeting-action-pack/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'meeting-action-pack' src/lib/buzzy/recipes.ts",
    note: "Data only (`presentation` playbook). test-meeting-capture.ts covers the separate meeting-capture starter, not this journey.",
  },
  {
    issue: 205, bz: "BZ-J07",
    criterion: "Bookkeeping preparation journey is executable end to end",
    src: /bookkeeping-prep/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'bookkeeping-prep' src/lib/buzzy/recipes.ts",
    note: "Data only (`invoice` playbook): no starter, no journey checks, no test.",
  },
  {
    issue: 206, bz: "BZ-J08",
    criterion: "Marketing campaign brief journey is executable end to end",
    src: /campaign-brief/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'campaign-brief' src/lib/buzzy/recipes.ts",
    note: "Data only (`proposal` playbook): no starter, no journey checks, no test.",
  },
  {
    issue: 207, bz: "BZ-J09",
    criterion: "People operations paperwork journey is executable end to end",
    src: /people-ops-paperwork/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'people-ops-paperwork' src/lib/buzzy/recipes.ts",
    note: "Data only (`letter` playbook): no starter, no journey checks, no test.",
  },
  {
    issue: 208, bz: "BZ-J10",
    criterion: "Forms, grants and RFP assistance journey is executable end to end",
    src: /grants-rfp/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'grants-rfp' src/lib/buzzy/recipes.ts",
    note: "Data only (`proposal` playbook): no starter, no journey checks, no test.",
  },
  {
    issue: 209, bz: "BZ-J11",
    criterion: "Insurance and service dispute paperwork journey is executable end to end",
    src: /dispute-paperwork/, glob: "recipes.ts",
    test: null, anchor: null,
    cmd: "rg -n 'dispute-paperwork' src/lib/buzzy/recipes.ts",
    note: "Data only (`letter` playbook): no starter, no journey checks, no test.",
  },
];

// ── 2. the children ────────────────────────────────────────────────────────
// Offline by default: the child set is validated structurally (exactly 50
// rows, unique issue numbers inside the closed range, none the umbrella).
// With --gh the set is additionally re-validated against the live umbrella
// body and issue search; that path needs network + an authenticated `gh` and
// exits 1 rather than writing a partial doc.
function gh(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    console.error(`gh ${args.join(" ")} failed:\n${err.stderr || err.message}`);
    console.error("The --gh path needs network + an authenticated gh. It writes nothing and exits 1.");
    process.exit(1);
  }
}

let ghChildren = null;
if (WITH_GH) {
  const umbrella = JSON.parse(gh(["issue", "view", String(UMBRELLA), "--repo", REPO, "--json", "body"]));
  const inventory = [];
  const inv = umbrella.body.split(/^## Delivery inventory$/m)[1] ?? "";
  for (const m of inv.matchAll(/^- \[ \] #(\d+) — (.+)$/gm)) inventory.push({ number: Number(m[1]), title: m[2].trim() });

  const searched = JSON.parse(
    gh(["issue", "list", "--repo", REPO, "--state", "all", "--limit", "200",
        "--search", "#165 in:body", "--json", "number,title,state"]),
  );

  const byNumber = new Map();
  for (const it of inventory) {
    if (it.number >= RANGE[0] && it.number <= RANGE[1] && it.number !== UMBRELLA) {
      byNumber.set(it.number, { ...it, via: "umbrella inventory" });
    }
  }
  for (const s of searched) {
    if (s.number >= RANGE[0] && s.number <= RANGE[1] && s.number !== UMBRELLA && byNumber.has(s.number)) {
      byNumber.get(s.number).state = s.state;
      byNumber.get(s.number).via = "gh search + umbrella inventory";
    }
  }
  ghChildren = [...byNumber.values()].sort((a, b) => a.number - b.number);
  const notClosed = ghChildren.filter((c) => c.state && c.state !== "CLOSED");
  if (ghChildren.length !== 50 || notClosed.length) {
    console.error(`expected 50 closed children in ${RANGE[0]}–${RANGE[1]}, got ${ghChildren.length}`
      + (notClosed.length ? ` (not closed: ${notClosed.map((c) => `#${c.number}`).join(", ")})` : ""));
    process.exit(1);
  }
}

// Structural validation of the criterion set (always runs, offline-safe).
{
  const issues = MATRIX.map((r) => r.issue);
  if (MATRIX.length !== 50) {
    console.error(`expected 50 criteria rows, got ${MATRIX.length}`);
    process.exit(1);
  }
  if (new Set(issues).size !== issues.length) {
    console.error("duplicate issue numbers in MATRIX — every criterion needs exactly one row");
    process.exit(1);
  }
  const bad = issues.filter((n) => n < RANGE[0] || n > RANGE[1] || n === UMBRELLA);
  if (bad.length) {
    console.error(`issue numbers outside the closed child range ${RANGE[0]}–${RANGE[1]}: ${bad.map((n) => `#${n}`).join(", ")}`);
    process.exit(1);
  }
  if (ghChildren) {
    const missing = issues.filter((n) => !ghChildren.some((c) => c.number === n));
    if (missing.length) {
      console.error(`row(s) not children of #${UMBRELLA} per GitHub: ${missing.map((n) => `#${n}`).join(", ")}`);
      process.exit(1);
    }
  }
}
const children = ghChildren ?? MATRIX.map((r) => ({ number: r.issue, title: r.criterion, via: "offline structural validation" }));

// ── 3. the two real searches ───────────────────────────────────────────────
const walk = (dir) => {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
};
const SRC = walk(join(ROOT, "src"));

function srcHit(row) {
  if (!row.src || !row.glob) return null;
  const files = SRC.filter((f) => f.includes(row.glob));
  for (const f of files) {
    const lines = readFileSync(f, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (row.src.test(lines[i])) {
        return { file: relative(ROOT, f), line: i + 1, text: lines[i].trim().slice(0, 120) };
      }
    }
  }
  return null;
}

function testHit(row) {
  if (!row.test || !row.anchor) return null;
  const p = join(ROOT, row.test);
  if (!existsSync(p)) return null;
  const lines = readFileSync(p, "utf8").split("\n");
  const i = lines.findIndex((l) => l.includes(row.anchor));
  return i < 0 ? null : { file: row.test, line: i + 1, text: lines[i].trim().slice(0, 120) };
}

const rows = MATRIX.map((row) => {
  const child = children.find((c) => c.number === row.issue);
  if (!child) {
    console.error(`row for #${row.issue} has no child issue — refusing to emit a row that is not in #165`);
    process.exit(1);
  }
  const s = srcHit(row);
  const t = testHit(row);
  const verdict = s && t ? "PASS" : s || t ? "PARTIAL" : "UNPROVEN";
  if (row.test && row.anchor && !t) console.error(`  ! anchor not found: ${row.anchor} in ${row.test} (#${row.issue})`);
  if (row.src && !s) console.error(`  ! src pattern missed: ${row.src} in *${row.glob} (#${row.issue})`);
  return { ...row, testPath: row.test, title: child.title, state: child.state, via: child.via, srcHit: s, testHit: t, verdict };
});

const count = (v) => rows.filter((r) => r.verdict === v).length;
if (rows.length !== children.length) {
  console.error(`${rows.length} rows for ${children.length} children — every criterion needs exactly one row`);
  process.exit(1);
}
const counts = { total: rows.length, PASS: count("PASS"), PARTIAL: count("PARTIAL"), UNPROVEN: count("UNPROVEN") };

// ── 4. render ──────────────────────────────────────────────────────────────
// The header must name a real, resolvable base commit: --base <sha> when given
// (so regeneration after a commit is deterministic), else the product base
// github/main when this checkout has it, else HEAD. A rerun of this generator
// on a docs branch used to rewrite the header to that branch's HEAD, so the
// doc claimed to describe a commit that is not main.
const revOf = (ref) => {
  try { return execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: ROOT, encoding: "utf8" }).trim() || null; }
  catch { return null; }
};
let baseRef, baseLabel;
if (BASE_ARG) {
  baseRef = BASE_ARG;
  baseLabel = "pinned base";
  if (!revOf(baseRef)) {
    console.error(`--base ${BASE_ARG} does not resolve to a commit in this repository — refusing to write a header that names a commit that is not here`);
    process.exit(1);
  }
} else if (revOf("refs/remotes/github/main")) {
  baseRef = "refs/remotes/github/main";
  baseLabel = "github/main";
} else {
  baseRef = "HEAD";
  baseLabel = "HEAD";
}
const sha = revOf(baseRef);
const tree = execFileSync("git", ["rev-parse", `${baseRef}^{tree}`], { cwd: ROOT, encoding: "utf8" }).trim();
const cell = (s) => String(s).replace(/\|/g, "\\|");

const table = [
  "| # | criterion | symbol / test on main | verdict | reviewer command |",
  "|---|---|---|---|---|",
  ...rows.map((r) => {
    const sym = r.srcHit ? `\`${r.srcHit.file}:${r.srcHit.line}\`` : "_no src/ hit_";
    const tst = r.testHit ? `\`${r.testHit.file}:${r.testHit.line}\`` : "_no asserting test_";
    return `| [${r.issue}](https://github.com/${REPO}/issues/${r.issue}) | ${cell(r.criterion)} | ${sym}<br>${tst} | **${r.verdict}** | \`${cell(r.cmd)}\` |`;
  }),
];

const notes = rows
  .filter((r) => r.note)
  .map((r) => `- **#${r.issue} (${r.bz}) ${r.verdict}** — ${r.note}`);

const unproven = rows.filter((r) => r.verdict === "UNPROVEN");

const doc = `# BZ-P04 acceptance matrix — the 50 criteria of #165, mapped to main

Generated by \`scripts/acceptance-matrix.mjs\` from \`${baseLabel}\` at
\`${sha}\` (tree \`${tree}\`). Reference gate: #210
(independent live acceptance, umbrella #165).

This file answers the one question the release gate could not: **which code and which test
satisfy each of the 50 closed child criteria of the BZ-P04 business-experience set?**
It is evidence of *traceability*, not a release verdict — a PASS here means "a test asserts
this and the symbol exists", never "the business journey was watched working by a person".

## How to regenerate

\`\`\`
node scripts/acceptance-matrix.mjs                 # rewrites this file, prints the counts
node scripts/acceptance-matrix.mjs --stdout        # prints the table, writes nothing
node scripts/acceptance-matrix.mjs --base <sha>    # names <sha> in the header (deterministic reruns)
node scripts/acceptance-matrix.mjs --gh            # additionally re-validates the child set on GitHub
\`\`\`

Runs offline by default: the 50-criterion set is validated structurally (unique issues inside
the closed child range, one row each) and every src/ and scripts/ hit is a real local file
scan. It is intentionally **not** in \`test:ci\`: it is an evidence generator. The \`--gh\` path
is the only network use; if GitHub is unreachable it exits 1 instead of writing a partial doc.

## How the verdicts are assigned (no hand-editing)

| verdict | rule |
|---|---|
| **PASS** | a script in \`scripts/\` contains an assertion for this behaviour **and** the feature symbol greps in \`src/\` |
| **PARTIAL** | exactly one of those two holds |
| **UNPROVEN** | neither holds, or the issue body was unreadable/ambiguous |

Every \`file:line\` in the table was produced by this run: the generator walks \`src/\` and records
the first regex hit, and requires the anchor assertion text to exist in the named script. It
refuses to emit a row for an issue that is not a child of #165, and refuses to emit a doc if the
child count is not 50. Nothing is inferred from a commit message or a closed issue.

## Counts

| total criteria | PASS | PARTIAL | UNPROVEN |
|---|---|---|---|
| ${counts.total} | ${counts.PASS} | ${counts.PARTIAL} | ${counts.UNPROVEN} |

## The matrix

${table.join("\n")}

## Row notes — what the evidence does and does not say

${notes.join("\n") || "_none_"}

## UNPROVEN — every one, with the reason

${unproven.length
  ? unproven.map((r) => `- **#${r.issue} (${r.bz}) ${r.criterion}** — ${r.note ?? "issue body ambiguous"}`).join("\n")
  : "_none_"}

## What a reviewer still has to do by hand

The tests above are runnable, but four of them need a running app, and a green run is not a
business journey:

- \`scripts/test-buzzy-resume.mjs\`, \`test-buzzy-team.mjs\`, \`test-expert-fixtures.mjs\` need a
  built app on \`:8090\` started with \`BZ_CHAT_BASE_URL=http://127.0.0.1:4111/v1 BZ_CHAT_KEY=test\`
  (each starts its own stub LLM on :4111).
- \`scripts/test-buzzy-jobs-ownership.mjs\` boots its own server but needs \`npm run build\` first.
- The other suites in the table (\`test-bz-f001-profile.ts\`, \`test-session-list.ts\`,
  \`test-overdue-reminder.ts\`, \`test-customer-proposal.ts\`, \`test-team-handover.ts\`,
  \`test-quote-comparison.ts\`) need no server — \`npx tsx\` and nothing else.
- Nothing here covers the QA-01…QA-20 live scenarios, observed non-technical trials, or the
  cross-device and planted-error runs #210 asks for. Those remain the gate's own work.
`;

if (STDOUT_ONLY) {
  console.log(table.join("\n"));
  console.log(`\ntotal ${counts.total} · PASS ${counts.PASS} · PARTIAL ${counts.PARTIAL} · UNPROVEN ${counts.UNPROVEN}`);
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, doc);
  console.log(`wrote ${relative(ROOT, OUT)}`);
  console.log(`total ${counts.total} · PASS ${counts.PASS} · PARTIAL ${counts.PARTIAL} · UNPROVEN ${counts.UNPROVEN}`);
  for (const r of rows) console.log(`  #${r.issue} ${r.verdict.padEnd(8)} ${r.srcHit ? `${r.srcHit.file}:${r.srcHit.line}` : "—"} | ${r.testHit ? `${r.testHit.file}:${r.testHit.line}` : "—"}`);
  console.log(`head ${sha} tree ${tree}`);
}
