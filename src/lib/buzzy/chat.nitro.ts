/**
 * Nitro handlers for /api/buzzy/**
 *
 * Session-gated via Better Auth (same pattern as /api/agent/*).
 * Thin h3 wrapper delegates to chatLoop() in server.ts.
 *
 * Routes:
 *   POST /api/buzzy/chat            — send a message, get a reply
 *   GET  /api/buzzy/models          — list available models (labels + ids)
 *   GET  /api/buzzy/memory          — aggregate memory for the Memory page
 *   GET  /api/buzzy/transcript      — restore chat (jobId or sessionId)
 *   GET  /api/buzzy/profile         — account-scoped business profile + defaults
 *   PUT  /api/buzzy/profile         — save profile fields (closed key set)
 *   POST /api/buzzy/profile/reuse   — copy chosen defaults into a job
 *   GET  /api/buzzy/companies       — companies on this account
 *   POST /api/buzzy/companies       — add a company (name only)
 *   POST /api/buzzy/companies/from-website — read a public site into a proposed card
 *   POST /api/buzzy/companies/:id/lines — confirm, edit, or drop one card line
 *   GET  /api/buzzy/sessions        — list user's sessions (?companyId= scopes)
 *   POST /api/buzzy/sessions        — create a session
 *   PATCH /api/buzzy/sessions/:id   — rename session title
 *   DELETE /api/buzzy/sessions/:id  — delete the conversation and everything inside it
 *                                    (the job, documents, papers, video books and the
 *                                    usage ledger survive — see deleteSession)
 *   POST /api/buzzy/sessions/:id/summary — generate AI summary
 *   POST /api/buzzy/papers          — read a dropped or pasted paper into proposed lines
 *   GET  /api/buzzy/papers          — latest paper on the active company (?companyId, ?jobId)
 *                                     with no jobId: only a paper whose job is still open
 *   DELETE /api/buzzy/papers/:id    — take the paper off the landing (accepted lines stay)
 *   GET  /api/buzzy/papers/:id/check — the inbound check: confirmed lines only, each with its place,
 *                                     the gaps, and up to three questions. No arithmetic verdict.
 *   POST /api/buzzy/papers/:id/check/cards — the tap: the obligation and question cards onto the
 *                                     Talk job's job.data.board. Idempotent; no mission, no spend.
 *   POST /api/buzzy/papers/:id/lines — confirm, correct, or drop one line
 *   POST /api/buzzy/money-check — compare a draft to the paper and the brief
 *   POST /api/buzzy/promise-check — mark a committing sentence; do not approve or send
 *   GET  /api/buzzy/whiteboards/:id — the Talk whiteboard kept in the account (null if none)
 *   PUT  /api/buzzy/whiteboards/:id — save it ({ state, baseRev }; 409 + the account's copy on a clash)
 *   GET  /api/buzzy/whiteboards/:id/versions — its history, newest first
 *   POST /api/buzzy/whiteboards/:id/versions/:vid/restore — go back to an earlier version
 *   GET  /api/buzzy/agents          — the Zilla agents (BeeZilla herself first), what + adds next, the colours
 *   POST /api/buzzy/agents          — add an agent ({ creature?, look?, name?, size?, color? })
 *   PATCH /api/buzzy/agents/:id     — change its name, colour, size, job or face
 *   DELETE /api/buzzy/agents/:id    — remove it (its conversations stay in History)
 *   POST /api/buzzy/agents/:id/identity — tell it its job ({ text, sessionId? })
 *   POST /api/buzzy/agents/colonies — make a colony from a drop ({ name?, purpose?, agents: [id, …] })
 *   PATCH /api/buzzy/agents/colonies/:id — change its name, purpose or whether it is open
 *   DELETE /api/buzzy/agents/colonies/:id — ungroup it (its agents stay, in its place)
 *   PUT  /api/buzzy/agents/layout   — the whole order and who is in which colony ({ items })
 *   GET  /api/buzzy/brain           — the brain: every folder and thing in it, A to Z (tidies when due)
 *   GET  /api/buzzy/brain/folder    — one folder (?path=): the bots that work there, its recent conversations
 *   GET  /api/buzzy/brain/agent/:id — an agent's folders (lit on top, grey below) and its History
 *   POST /api/buzzy/brain/tidy      — tidy now
 *   POST /api/buzzy/brain/folders   — make a folder ({ parent, name }); DELETE ?path= removes one you made
 *   PUT  /api/buzzy/brain/place     — move a memory, conversation, file or recipe ({ item, path })
 */

import { createLinuxReleaseReader } from "./linux-release";
import { defineEventHandler, getMethod, getHeader, getCookie, setCookie, setResponseHeader, setResponseStatus, type H3Event } from "h3";
import { chatLoop, type FlowStep } from "./server";
import { pictureLookStatus, pictureLookDetail } from "./vision";
import { withBoardTrace, traceOutput, traceTool, traceFlow, type TraceSink } from "./boardTrace";
import { mirrorSoon } from "./localFolder";
import { normalizeTimeZone } from "./scheduleJob";
import { jobAccess } from "./jobAccess";
import { cleanBoardView } from "./boardView";
import { withLlmOverride } from "./llm";
import { overrideFor, keySummary, saveKey, deleteKey, KEY_PROVIDERS } from "./userKeys";
import { enrichLater, backfillTags, recallPrompt, rememberPrompt } from "./tags";
import { searchWork, validateSearchQuery } from "./searchWork";
import { displayJobStatus, seedFirstQuestion } from "./jobLifecycle";
import { listBoardRecipes, saveBoardRecipe, deleteBoardRecipe } from "./boardRecipes";
import { boardBuildResponse, readBuildRequest } from "./boardOrchestrator";
import { whiteboardRoute, WHITEBOARD_MAX_BYTES, WHITEBOARD_MAX_REQUEST_BYTES, placeCard, getWhiteboard, ownsBoard, saveWhiteboard } from "./whiteboards";
import { agentsRoute, agentForSession, ownsAgent, AGENT_BODY_MAX_BYTES, type AgentTurn } from "./agents";
import { attachTalks, facesFor, talkersIn, talksIn, BEEZILLA, type TalkEvent } from "./agentTalk";
import { brainRoute, noteTurn } from "./brain";
import type { VoiceHandlers } from "./voice";
import { hush, speakingNow } from "./liveVoice";
import { readBeatNow } from "./onBeat";
import type { BeatEvent } from "./beatVoice";
import { summarizeSessionNow } from "./sessions";
import { AGENT_PARAM, deleteSession, listSessions, patchSession, pinFields } from "./sessionList";
import { publicCategories } from "./sessionCategories";
import { readChatBody, ChatBodyTooLarge } from "./chatBody";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { bindRole, DEAL_ROLES, decideDuplicate, isDealRole, readPhoto } from "./cre/intake";
import { dealMemoJobsToday, readDealMemoJob, dealMemoRecipeRefusal } from "./cre/jobs";
import { dealMemoConfigured, dealMemoRecipeHash, startDealMemoRun, type DealMemoLoanRequest } from "@/lib/private/dealMemoRun";
import { contentTypeForKind, sniffKind } from "./cre/bytes";
import { documentContentFromMarkdown, markdownTableToCsv } from "./cre/outputs";
import { getModels, chatCompletion } from "./llm";
import { getSql, type Sql } from "@/lib/db";
import { honchoAvailable } from "./honcho";
import { getModeReply as getPrivacyModeReply, setMode as setPrivacyMode } from "./openBoards";
import { validateGraph, saveGraph, listGraphs, loadGraph, saveOrchestrationGraph, listGraphRevisions, loadGraphRevision, deleteGraph } from "./graphs";
import { parseGraphDetailPath } from "./orchestration";
import { generateMusic, makeSong, musicConfigured, storeAudio, storeSong } from "./music";
import { fileTitleOf } from "./fileNames";
import { conversationPictures } from "./chatPictures";
import { recordPolledVideoState } from "./videoPoll";
import { storeImage } from "./art";
import { fetchBoardPicture } from "./boardPicture";
import { createModelTask, readModelTask, storeModel, threeDConfigured, parseJobId, jobOwner, nextStep, fetchModel, glbSummary } from "./models3d";
import {
  VIDEO_RECIPES,
  clipFirstFrame,
  createClipJob,
  fetchVideoFile,
  followClipJob,
  noteVideoState,
  pollClipJob,
  readVideoJob,
  resumeClipJobs,
  storeVideoAsset,
  videoConfigured,
  videoDailyLimit,
  videoJobOwnedBy,
  videoJobsToday,
} from "./video";
import { clipConfigured, isClipJob } from "./clip";
import { fetchPageText } from "./webpage";
import { resolvePinLive, resolveReviewLive, frontierAsOfLive, frontierAsOf, getSnapshot, saveSnapshot, validateSnapshot, providerOf, type ModelPin } from "./frontier";
import { startRun, resumeRun, readRun } from "./runner";
import { fireOrchestratedJob } from "./orchSchedule";
import { priceTable, frontierModels } from "./pricing";
import { buildRanking } from "./ranking";
import { assetResponsePolicy, mediaRange } from "./assetPolicy";
import {
  getProfile,
  saveProfile,
  reuseDefaults,
  PROFILE_FIELDS,
  getBrandKit,
  saveBrandKit,
  getBrandKitLogo,
  brandForRender,
  type RenderBrand,
} from "./profile";
import { isRememberedKey, updateRememberedFact, deleteRememberedFact } from "./remember";
import { readModelPrefs, writeModelPrefs } from "./modelPrefs";
import { MODEL_POLICY_VERSION } from "./modelPolicy";
import {
  reserveInference,
  describeEntitlement,
  getEntitlement,
  recordUsage,
  revokeTokens,
  setPlan,
  type PlanName,
} from "./entitlements";
import { deliveryEnabled, mailGate, recordMailSent } from "./mailGate";
import { deliverOutboundMail } from "./mailSender";
import {
  conversationWindowFor,
  contextState,
  CONTEXT_TOOL_OVERHEAD_TOKENS,
  CONTEXT_PROMPT_OVERHEAD_TOKENS,
} from "./context";
import { fallbackCompanyName, readPublicWebsite, WEBSITE_SOURCE } from "./website";
import { checkMoney, type MoneyBriefLine, type MoneyFact } from "./money";
import { checkPromise } from "./promise";
import { cleanFilename, deletePaper, latestPaper, paperForConversation, savePaper, updatePaperLine } from "./paper";
import { inboundCheck, inboundWriteCards } from "./inboundCheck";
import { readQuoteCheck } from "./quoteCheck";
import { readPaperChanges } from "./paperChanges";
import { readTimeCheck } from "./timeCheck";
import { readPaperParties } from "./paperParties";
import { readPaperMoney } from "./paperMoney";
import { buildWeeklyDigest } from "./digest";
import { rebuildCustomerMemory, memoryContextBlock, extractTemplateStructure, type CustomerMemoryEntry } from "./customer";
import { buildExportBundle, deleteAccountData } from "./portability";
import { recordJobEvent } from "./jobEvents";
import {
  cancelScheduledJob,
  createScheduledJob,
  dueScheduledJobs,
  listScheduledJobs,
  markScheduledRun,
  normalizeCadence,
  saveScheduledDraft,
  scheduleAgentId,
  setScheduledEnabled,
} from "./scheduled";
import { setDocumentAcceptance, staleApproval, materializeDraft, summarizeChanges, acceptedDocumentForExecution } from "./documents";
// CR-85: the follow-through ("Your next steps") derived at the approve tap.
import { composeFollowThrough, buildFollowThroughIcs, proposeFollowThroughSteps, type FollowThrough } from "./followThrough";
import { ensureExecutionBoard } from "./execution";

import { renderTextPdfDocument } from "./pdf";
import { renderDocument } from "./artifact";
import { renderInfographicPdf } from "./pdf";
import {
  infographicFilename,
  infographicToText,
  renderInfographicSvg,
  validateInfographicSpec,
  type InfographicSpec,
} from "./infographic";
// #347's export shaper replaced the renderVersionDocx call, so only the
// format helper and the type stay from main's import (renderDocument is
// imported above); dropping the unused name keeps lint clean.
import { documentArtifactFormat, type DocumentArtifact } from "./artifact";
import { singleEventIcs, looksLikeCalendarIcs } from "./calendarDates";
import { projectImageAssetIds, recordProjectImage } from "./projectImages";
import { TOOL_REGISTRY } from "./tools";
import { reviewSeparately, type ReviewCheck } from "./review";
import { STARTERS, getStarter, discoveryFor } from "./starters";
import { recordTelemetry, successSummary, TELEMETRY_DISCLOSURE } from "./telemetry";
import { readTurns, readTurnSummary, type TurnsViewer } from "./turnTrace";
import { RECIPES, UNIVERSAL_STATEMENTS, getRecipe, validateRecipe, boundaryViolations } from "./recipes";
import { overdueReminderChecks, reminderOwnerText } from "./overdueReminder";
import { customerProposalChecks } from "./customerProposal";
import { teamHandoverChecks } from "./teamHandover";
import { quoteComparisonChecks } from "./quoteComparison";
import { meetingChecks, meetingSourceText } from "./meetingCapture";
import { ownerWordsFromJobData } from "./ownerWords";
import { resolveActingAccount, guard, canPerform, denialReason, TEAM_ACTIONS, DELEGATABLE, authorize, type MemberRole } from "./team";
import { STATEMENT_IDS, DEEPENING_IDS } from "./questions";
import { createHash } from "node:crypto";
import { transcribeAudio, transcribeFirst, formatFromContentType, ASR_MAX_BYTES, normalizeVocab, transcribeErrorPayload } from "./asr";
import {
  ASR_MAX_SECONDS,
  ASR_PER_IP_HOUR,
  ASR_ROUTE_PER_HOUR,
  FEEDBACK_BODY_MAX,
  FEEDBACK_DIAG_MAX_BYTES,
  LIMITS,
  appSha,
  clientIp,
  feedbackPepper,
  anonIpHash,
  makeRef,
  newFeedbackId,
  pathOnly,
  sanitizeDiag,
  wavDurationSeconds,
  wavLoudestLevel,
  SILENCE_LEVEL,
  checkScreenshot,
  listFeedback,
  feedbackScreenshot,
  userIdForEmail,
  isAdminEmail,
} from "./feedback";

/**
 * Largest single file the bulk asset path will store. A skills corpus is
 * thousands of small files (markdown + images); anything this big is a video or
 * a mistake, and one 200 MB body would take the whole process down with it.
 */
const ASSET_MAX_BYTES = 25 * 1024 * 1024;

/**
 * One latency sample. Two sources: `server` (our own stage timings) and
 * `client` (what the owner actually experienced — mic stop → first sound →
 * turn end). Kept apart on purpose: a slow model and a slow client are
 * different bugs. Identity and timings only, never text or audio.
 */
async function recordVoiceMetrics(
  sql: Sql,
  row: {
    userId: string;
    jobId?: string | null;
    sessionId?: string | null;
    source: "client" | "server";
    mode?: string | null;
    model?: string | null;
    asrMs?: number | null;
    ttftMs?: number | null;
    ttfaMs?: number | null;
    turnMs?: number | null;
    extractMs?: number | null;
    llmMs?: number | null;
    honchoMs?: number | null;
    replyChars?: number | null;
    audioBytes?: number | null;
    spoken?: boolean;
    lane?: string | null;
    speechMs?: number | null;
    preRollMs?: number | null;
  },
): Promise<void> {
  try {
    await sql`
      INSERT INTO buzzy_voice_metrics
        (user_id, job_id, session_id, source, mode, model, asr_ms, ttft_ms, ttfa_ms,
         turn_ms, extract_ms, llm_ms, honcho_ms, reply_chars, audio_bytes, spoken, lane, speech_ms, pre_roll_ms)
      VALUES
        (${row.userId}, ${row.jobId ?? null}, ${row.sessionId ?? null}, ${row.source},
         ${row.mode ?? null}, ${row.model ?? null}, ${row.asrMs ?? null}, ${row.ttftMs ?? null},
         ${row.ttfaMs ?? null}, ${row.turnMs ?? null}, ${row.extractMs ?? null},
         ${row.llmMs ?? null}, ${row.honchoMs ?? null}, ${row.replyChars ?? null},
         ${row.audioBytes ?? null}, ${row.spoken ?? false}, ${row.lane ?? null}, ${row.speechMs ?? null},
         ${row.preRollMs ?? null})
    `;
  } catch (err) {
    // A lost metric must never break a turn.
    console.warn("[buzzy/voice-metrics] insert failed:", err instanceof Error ? err.message : err);
  }
}

/**
 * Lockdown, from the account's saved privacy mode: nothing leaves BeeZilla. A mode that cannot be read counts as Lockdown
 * here, so the worst a failed read costs is plainer search words, never a file's name sent to a model.
 */
async function lockdownOn(sql: Sql, userId: string): Promise<boolean> {
  try {
    const pm = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
    return pm[0]?.mode === "lockdown";
  } catch {
    return true;
  }
}

/** Parse JSON safely; return a fallback object on malformed input. */
function safeParseJson(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function queryValue(fullPath: string, key: string): string | null {
  const qs = fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "";
  if (!qs) return null;
  const v = new URLSearchParams(qs).get(key);
  if (!v || v === "null") return null;
  return v;
}

function isCompanyId(id: string): boolean {
  return /^co_[a-z0-9]{8,32}$/.test(id);
}

function asMoneyBrief(raw: unknown): MoneyBriefLine[] {
  if (!Array.isArray(raw)) return [];
  const out: MoneyBriefLine[] = [];
  for (const row of raw.slice(0, 12)) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const status = rec.status === "confirmed" || rec.status === "skipped" || rec.status === "open" || rec.status === "proposed"
      ? rec.status
      : "open";
    out.push({
      label: typeof rec.label === "string" ? rec.label.slice(0, 80) : "",
      value: typeof rec.value === "string" ? rec.value.slice(0, 500) : "",
      status,
    });
  }
  return out;
}

function companyName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim().replace(/\s+/g, " ").slice(0, 80);
  return name || null;
}

type CompanyRow = {
  id: string;
  name: string;
  one_liner: string;
  website: string;
  created_at: string;
  updated_at: string;
};

type FactRow = {
  id: string;
  company_id: string;
  fact_key: string;
  label: string;
  value: string;
  status: string;
  source_label: string;
  source_page: string;
  original_value: string;
};

const FACT_ORDER = ["name", "does", "serves", "locations", "voice"];

function linePayload(row: FactRow) {
  return {
    id: row.id,
    key: row.fact_key,
    label: row.label,
    value: row.value,
    status: row.status,
    source: row.source_label,
    page: row.source_page,
    edited: row.original_value !== "" && row.value !== row.original_value,
  };
}

function companyPayload(row: CompanyRow, facts: FactRow[] = []) {
  const lines = facts
    .filter((f) => f.company_id === row.id && f.status !== "dropped")
    .sort((a, b) => FACT_ORDER.indexOf(a.fact_key) - FACT_ORDER.indexOf(b.fact_key))
    .map(linePayload);
  return {
    id: row.id,
    name: row.name,
    oneLiner: row.one_liner || "",
    website: row.website || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines,
    facts: lines.filter((l) => l.status === "confirmed"),
  };
}

function factValue(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
  const v = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 280);
  return v || null;
}

async function confirmedCompanyContext(
  sql: Sql,
  userId: string,
  companyId: string,
): Promise<{ name: string; facts: Array<{ label: string; value: string }> } | null> {
  if (!isCompanyId(companyId)) return null;
  const rows = await sql<CompanyRow>`
    SELECT id, name, one_liner, website, created_at, updated_at
    FROM buzzy_companies
    WHERE id = ${companyId} AND user_id = ${userId}
    LIMIT 1
  `;
  if (!rows.length) return null;
  const facts = await sql<FactRow>`
    SELECT id, company_id, fact_key, label, value, status, source_label, source_page, original_value
    FROM buzzy_company_facts
    WHERE user_id = ${userId} AND company_id = ${companyId} AND status = 'confirmed'
    ORDER BY created_at ASC
    LIMIT 20
  `;
  return {
    name: rows[0].name,
    facts: facts
      .filter((f) => typeof f.value === "string" && f.value.trim())
      .map((f) => ({ label: f.label || f.fact_key, value: f.value })),
  };
}

async function companyFacts(sql: Sql, userId: string, companyId?: string): Promise<FactRow[]> {
  return companyId
    ? await sql<FactRow>`
        SELECT id, company_id, fact_key, label, value, status, source_label, source_page, original_value
        FROM buzzy_company_facts
        WHERE user_id = ${userId} AND company_id = ${companyId} AND status <> 'dropped'
        ORDER BY created_at ASC
        LIMIT 20
      `
    : await sql<FactRow>`
        SELECT id, company_id, fact_key, label, value, status, source_label, source_page, original_value
        FROM buzzy_company_facts
        WHERE user_id = ${userId} AND status <> 'dropped'
        ORDER BY created_at ASC
        LIMIT 250
      `;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function headersFromEvent(event: any): Headers {
  const rawHeaders = event.node?.req?.headers ?? event.req?.headers;
  if (rawHeaders instanceof Headers) return rawHeaders;
  const init: [string, string][] = Object.entries(
    (rawHeaders ?? {}) as Record<string, string | string[] | undefined>,
  ).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

/** The controller behind each request's signal, so a dead reply stream can end it too (BZ015). */
const requestLeavers = new WeakMap<object, AbortController>();

/** BZ015: the reply stream was cancelled, or a write to it failed: the person has gone. */
function personLeft(event: object): void {
  requestLeavers.get(event)?.abort();
}

/**
 * CR-65 (#743): this request's own signal — it fires when the person leaves (their
 * socket closes before the response is finished) or when they cancel the send.
 * h3 hands us the Node request/response, which is the only place a disconnect is
 * visible, so the signal is built here and handed to chatLoop: every model call and
 * tool in that turn stops on it instead of spending for nobody.
 */
function requestSignal(event: any): AbortSignal {
  const controller = new AbortController();
  const res = event?.node?.res;
  const req = event?.node?.req;
  // A normal end also closes the response; only an unfinished one is a walk-away.
  const gone = () => {
    if (controller.signal.aborted) return;
    if (res && res.writableFinished) return;
    controller.abort();
  };
  try {
    res?.on?.("close", gone);
    req?.on?.("aborted", gone);
    // BZ015: the server adapter's own signal says the same, also where there is no Node socket.
    if (event?.req?.signal?.aborted) gone();
    else event?.req?.signal?.addEventListener?.("abort", gone, { once: true });
  } catch {
    /* no socket to watch: the turn simply has no signal */
  }
  requestLeavers.set(event, controller);
  return controller.signal;
}

/**
 * Operator read-back. The owner asking "review my last turn" cannot be answered
 * from a signed-in endpoint, and timing rows carry no message text — so a
 * timing-only read is allowed with the ops key. Never widen this to content.
 */
function opsAuthorized(event: any): boolean {
  const want = (process.env.BZ_OPS_KEY || "").trim();
  if (!want) return false;
  const got = (headersFromEvent(event).get("x-bz-ops-key") || "").trim();
  return got.length > 0 && got === want;
}

/**
 * Who may read other people's reports and change their plan.
 *
 * Two doors, deliberately: the ops key (scripts, the console), and a signed-in
 * account whose email is in BZ_ADMIN_EMAILS (a human on /buzzy/testers, who
 * cannot carry an ops key in a browser). Revoking an admin is a variable change.
 */
async function adminAuthorized(event: any): Promise<boolean> {
  if (opsAuthorized(event)) return true;
  const user = await getSessionUserFromHeaders(headersFromEvent(event)).catch(() => null);
  if (!user) return false;
  return isAdminEmail((user as { email?: string | null }).email ?? null);
}

/**
 * The Windows installer's address, read from the same feed installed copies
 * read — never hard-coded, never mirrored.
 *
 * Two traps this closes:
 *  1. Asset filenames carry the version (`BeeZilla-Setup-<ver>.exe`), so any
 *     URL typed into a page rots on the next release. The feed names the
 *     current file, so the page asks the feed instead of guessing.
 *  2. `releases/latest` is not the desktop's feed. electron-updater was once
 *     pointed at it (BZ-D1) and asked for releases/download/v0.3.0/latest.yml
 *     forever. The desktop reads the `desktop-channel` release; a Download
 *     page that advertised the Latest slot instead would show a version the
 *     updater will never offer.
 */
const DESKTOP_FEED_URL = (
  process.env.BZ_DESKTOP_FEED_URL ||
  "https://github.com/GumbyEnder/agent-relay/releases/download/desktop-channel"
).replace(/\/+$/, "");
const DESKTOP_RELEASES_URL = "https://github.com/GumbyEnder/agent-relay/releases";
const DESKTOP_CACHE_MS = 5 * 60 * 1000;

type DesktopRelease = {
  version: string;
  fileName: string;
  url: string;
  size: number | null;
  sha512: string | null;
  feedUrl: string;
  releaseUrl: string;
  releasesUrl: string;
  fetchedAt: string;
};

let desktopCache: { at: number; body: DesktopRelease } | null = null;

/** latest.yml is a fixed, tiny shape written by desktop/release.mjs — no need
 *  to pull a YAML parser in for six keys, but do not assume ordering. */
function parseLatestYml(text: string): { version?: string; file?: string; size?: number | null; sha512?: string | null } {
  const version = /^version:\s*(\S+)\s*$/m.exec(text)?.[1];
  const path = /^path:\s*(\S+)\s*$/m.exec(text)?.[1];
  const fileUrl = /^\s*-\s*url:\s*(\S+)\s*$/m.exec(text)?.[1];
  const size = /^\s*size:\s*(\d+)\s*$/m.exec(text)?.[1];
  const sha512 = /^sha512:\s*(\S+)\s*$/m.exec(text)?.[1] || /^\s*sha512:\s*(\S+)\s*$/m.exec(text)?.[1];
  return { version, file: path || fileUrl, size: size ? Number(size) : null, sha512: sha512 ?? null };
}

async function readDesktopRelease(): Promise<DesktopRelease> {
  const now = Date.now();
  if (desktopCache && now - desktopCache.at < DESKTOP_CACHE_MS) return desktopCache.body;
  const res = await fetch(`${DESKTOP_FEED_URL}/latest.yml`, {
    redirect: "follow",
    headers: { "user-agent": "beezilla-site" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`feed answered ${res.status}`);
  const parsed = parseLatestYml(await res.text());
  if (!parsed.version || !parsed.file) throw new Error("feed has no version/path");
  const body: DesktopRelease = {
    version: parsed.version,
    fileName: parsed.file.split("/").pop() as string,
    url: /^https?:\/\//.test(parsed.file) ? parsed.file : `${DESKTOP_FEED_URL}/${parsed.file}`,
    size: parsed.size ?? null,
    sha512: parsed.sha512 ?? null,
    feedUrl: `${DESKTOP_FEED_URL}/latest.yml`,
    releaseUrl: `${DESKTOP_RELEASES_URL}/tag/desktop-v${parsed.version}`,
    releasesUrl: DESKTOP_RELEASES_URL,
    fetchedAt: new Date().toISOString(),
  };
  desktopCache = { at: now, body };
  return body;
}

const readLinuxRelease = createLinuxReleaseReader();

// ── Finished 3D models (GET /api/buzzy/model3d/:id) ──────────────────
// A finished model, per person and job, for half an hour: a poll after the first (another
// tab, or the page coming back for the FBX copy) gets the same answer without fetching the
// model from Meshy again, and two polls at the same moment share one fetch.
type ModelAnswer = { status: number; body: Record<string, unknown> };
type FbxAsset = { id: number; url: string; name: string; bytes: number; type: string };
const MODEL_KEEP_MS = 30 * 60 * 1000;
const finishedModels = new Map<string, { at: number; body: Record<string, unknown> }>();
const finishingModels = new Map<string, Promise<ModelAnswer>>();
// The FBX copy (the quad mesh, for Blender), fetched once per job in the background: the
// .glb is never held back by a slow FBX host.
const modelCompanions = new Map<string, { at: number; fbx: FbxAsset | null | undefined; p: Promise<FbxAsset | null> }>();
// Models known to have come back bare and waiting to be painted again (Lockdown on, or the
// privacy setting unread): a poll checks whether it may go on before fetching the model again.
const bareWaiting = new Map<string, number>();
function forgetOldModels(now: number): void {
  for (const [k, v] of finishedModels) if (now - v.at > MODEL_KEEP_MS) finishedModels.delete(k);
  for (const [k, v] of modelCompanions) if (now - v.at > MODEL_KEEP_MS) modelCompanions.delete(k);
  for (const [k, at] of bareWaiting) if (now - at > 24 * 60 * 60 * 1000) bareWaiting.delete(k);
}
function fetchCompanion(key: string, userId: string, fbxUrl: string, name: string): void {
  if (modelCompanions.has(key)) return;
  const entry: { at: number; fbx: FbxAsset | null | undefined; p: Promise<FbxAsset | null> } = { at: Date.now(), fbx: undefined, p: Promise.resolve(null) };
  entry.p = (async () => {
    const bytes = await fetchModel(fbxUrl);
    if (!bytes) return null;
    const kept = await storeModel(userId, bytes, name, "model/fbx");
    return kept ? { id: kept.id, url: `/api/buzzy/assets/${kept.id}`, name, bytes: kept.bytes, type: "model/fbx" } : null;
  })().catch(() => null).then((fbx) => { entry.fbx = fbx; return fbx; });
  modelCompanions.set(key, entry);
}
/** The finished answer with its FBX copy when that is in (waited for a few seconds at most). */
async function withCompanion(key: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const c = modelCompanions.get(key);
  if (!c) return body;
  if (c.fbx === undefined) await Promise.race([c.p, new Promise((r) => setTimeout(r, 4000))]);
  if (c.fbx) return { ...body, fbx: c.fbx };
  return c.fbx === undefined ? { ...body, fbxPending: true } : body;
}

/** PNG width/height from its IHDR, so a board card is never stretched. */
function pngSizeOf(bytes: Buffer): { w: number; h: number } | null {
  if (bytes.byteLength < 24) return null;
  if (bytes[0] !== 0x89 || bytes.toString("latin1", 1, 4) !== "PNG") return null;
  const w = bytes.readUInt32BE(16);
  const h = bytes.readUInt32BE(20);
  return w > 0 && h > 0 ? { w, h } : null;
}

// A browser's explicit choice survives page/panel navigation. The cookie is only
// a preference, never authority: every scoped request rechecks active membership.
// Bind it to the signed-in identity so a different login cannot inherit it.
const TEAM_ACCOUNT_COOKIE = "bz_team_account";
function requestedTeamAccount(event: H3Event, userId: string): string | null {
  const explicit = queryValue(event.path ?? "", "owner");
  if (explicit !== null) return explicit || "self";
  try {
    const choice = JSON.parse(getCookie(event, TEAM_ACCOUNT_COOKIE) || "null");
    return choice?.userId === userId && typeof choice.ownerId === "string" ? choice.ownerId : null;
  } catch { return null; }
}

export default defineEventHandler(async (event) => {
  const method = getMethod(event);
  // In this (tanstack/nitro) runtime `event.path` carries the query string, so
  // route matching silently failed for any `/api/buzzy/…?x=y` URL ("Not found").
  // Split it: `path` is the pathname, the query is parsed where needed.
  const fullPath = event.path ?? "";
  const path = fullPath.split("?")[0];

  // ── GET /api/buzzy/shared/:token — PUBLIC controlled-share read (BZ-F021) ─
  // The ONLY unauthenticated buzzy route. Serves exactly one pinned version
  // of one document while the link is unexpired and unrevoked. Completion
  // never makes anything public — a human created this link explicitly.
  const sharedMatch = path.match(/^\/api\/buzzy\/shared\/(sh_[A-Za-z0-9]{20,40})$/);
  if (method === "GET" && sharedMatch) {
    const sql = await getSql();
    const rows = await sql`
      SELECT s.id, s.doc_id, s.version, s.expires_at, s.revoked_at,
             d.title, (SELECT content FROM buzzy_document_versions v
                        WHERE v.doc_id = s.doc_id AND v.version = s.version) AS content
      FROM buzzy_share_links s
      JOIN buzzy_documents d ON d.id = s.doc_id
      WHERE s.token = ${sharedMatch[1]}
      LIMIT 1
    `;
    const link = rows[0];
    if (!link || link.revoked_at || new Date(String(link.expires_at)).getTime() < Date.now()) {
      setResponseStatus(event, 410);
      return { error: "That link has expired or been turned off. Ask the owner for a fresh one.", code: "link_gone" };
    }
    if (link.content == null) {
      setResponseStatus(event, 410);
      return { error: "That document version is no longer available.", code: "link_gone" };
    }
    return {
      title: link.title,
      version: link.version,
      content: link.content,
      note: "Shared by the owner as a read-only link. It expires and can be turned off at any time.",
    };
  }

  // ── CR-6 feedback — POST /api/buzzy/feedback, anonymous and signed in ──
  // The consumer host keeps no GET for feedback at all; the row is readable only
  // through the admin triage API on the console host.
  if (method === "POST" && path === "/api/buzzy/feedback") {
    const pepper = feedbackPepper();
    if (!pepper) {
      // 7318: both services share one pepper, and a deployment without it cannot
      // hash an address. Refuse rather than insert a raw-IP-derived value or a
      // placeholder that would make every anonymous report the same reporter.
      setResponseStatus(event, 503);
      return { ok: false, error: "Feedback is not configured on this deployment.", code: "feedback_unavailable" };
    }
    const headers = headersFromEvent(event);
    const user = await getSessionUserFromHeaders(headers).catch(() => null);
    // Always a key: an unknown address lands in the shared "unknown" bucket
    // rather than skipping the anonymous caps (frodo F1, 7331). The arm below
    // used to be `else if (hashed)`, which made a header miss a free pass on a
    // public write door.
    const hashed = anonIpHash(clientIp(headers), pepper);
    let raw: any;
    try {
      raw = await event.req.json();
    } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "Send a JSON body.", code: "bad_json" };
    }
    const body = typeof raw?.body === "string" ? raw.body.trim() : "";
    if (body.length < 1) {
      setResponseStatus(event, 400);
      return { ok: false, error: "Tell us what happened first.", code: "empty" };
    }
    if (body.length > FEEDBACK_BODY_MAX) {
      setResponseStatus(event, 400);
      return { ok: false, error: `Keep it under ${FEEDBACK_BODY_MAX} characters.`, code: "too_long" };
    }
    let diagBytes = 0;
    try {
      diagBytes = Buffer.byteLength(JSON.stringify(raw?.diag ?? null), "utf8");
    } catch {
      diagBytes = FEEDBACK_DIAG_MAX_BYTES + 1;
    }
    if (diagBytes > FEEDBACK_DIAG_MAX_BYTES) {
      setResponseStatus(event, 413);
      return { ok: false, error: "The diagnostic is too large to accept.", code: "diag_too_large" };
    }
    const clean = sanitizeDiag(raw?.diag ?? null);
    // The picture (0062). Validated before any limit is counted, so a rejected
    // upload never burns the person's hourly allowance.
    const shot = checkScreenshot(raw?.screenshot ?? null);
    if (!shot.ok) {
      setResponseStatus(event, 400);
      return shot;
    }
    const sql = await getSql();
    const userId = user?.id ?? null;

    // Limits are counted from the table, so they survive a restart and hold
    // across both services. Both arms are scoped to the window FIRST: a row whose
    // ip_hash was nulled at 90 days can never be compared against this request.
    let retryAfter = 3600;
    if (userId) {
      const rows = (await sql`
        SELECT count(*)::int AS n, min(created_at) AS oldest
        FROM buzzy_feedback
        WHERE user_id = ${userId} AND created_at > now() - interval '1 hour'
      `) as Array<{ n: number; oldest: string | null }>;
      if ((rows[0]?.n ?? 0) >= LIMITS.userHour) {
        const oldest = rows[0]?.oldest ? new Date(rows[0].oldest).getTime() : Date.now();
        retryAfter = Math.max(60, Math.ceil((oldest + 3600_000 - Date.now()) / 1000));
      } else retryAfter = 0;
    } else {
      const hour = (await sql`
        SELECT count(*)::int AS n, min(created_at) AS oldest
        FROM buzzy_feedback
        WHERE ip_hash = ${hashed} AND created_at > now() - interval '1 hour'
      `) as Array<{ n: number; oldest: string | null }>;
      const day = (await sql`
        SELECT count(*)::int AS n
        FROM buzzy_feedback
        WHERE ip_hash = ${hashed} AND created_at > now() - interval '1 day'
      `) as Array<{ n: number }>;
      if ((hour[0]?.n ?? 0) >= LIMITS.anonHour || (day[0]?.n ?? 0) >= LIMITS.anonDay) {
        const oldest = hour[0]?.oldest ? new Date(hour[0].oldest).getTime() : Date.now();
        retryAfter = Math.max(60, Math.ceil((oldest + 3600_000 - Date.now()) / 1000));
      } else retryAfter = 0;
    }
    if (retryAfter > 0) {
      setResponseHeader(event, "Retry-After", String(retryAfter));
      setResponseStatus(event, 429);
      return {
        ok: false,
        code: "rate_limited",
        error: `Too many reports from this connection — try again in ${Math.ceil(retryAfter / 60)} minutes.`,
        retryAfter,
      };
    }

    const diag = clean.diag
      ? {
          ...clean.diag,
          page: { ...(clean.diag.page as Record<string, unknown>), app_sha: appSha() },
          account: { signed_in: Boolean(userId), user_id: userId },
          redactions: { count: clean.redactions, kinds: clean.kinds },
        }
      : null;
    const pageUrl = pathOnly(raw?.page_url ?? (clean.diag?.page as any)?.url ?? null);
    const route = (typeof raw?.route === "string" ? raw.route.trim().slice(0, 40) : null) || null;
    const ua = (getHeader(event, "user-agent") || "").slice(0, 400) || null;

    let ref = "";
    let id = "";
    let receivedAt = new Date().toISOString();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      ref = makeRef();
      id = newFeedbackId();
      try {
        const inserted = (await sql`
          INSERT INTO buzzy_feedback
            (id, ref, user_id, body, page_url, route, app_sha, diag, diag_redactions, ip_hash, ua, screenshot)
          VALUES (${id}, ${ref}, ${userId}, ${body}, ${pageUrl}, ${route}, ${appSha()},
                  ${diag ? JSON.stringify(diag) : null}::jsonb, ${clean.redactions}, ${hashed}, ${ua}, ${shot.value})
          RETURNING ref, created_at
        `) as Array<{ ref: string; created_at: string }>;
        if (inserted[0]) {
          ref = inserted[0].ref;
          receivedAt = new Date(inserted[0].created_at).toISOString();
        }
        attempt = 99;
      } catch (e) {
        // A ref collision is the only recoverable case; anything else is a real
        // failure and must not be retried into five copies of the same report.
        const msg = String((e as Error)?.message || e);
        if (!/duplicate key|unique/i.test(msg)) throw e;
      }
    }
    setResponseStatus(event, 201);
    return { ok: true, ref, received_at: receivedAt };
  }

  // ── CR-6 — POST /api/buzzy/feedback/transcribe, anonymous ─────────────
  // Own handler on purpose: /api/buzzy/transcribe is session-gated, and logging
  // out to leave feedback was the blocker. No client vocabulary (the account
  // vocabulary is tenant data), no voice_metrics row (user_id is NOT NULL there),
  // no file and no row: the clip lives in memory for the length of this call.
  if (method === "POST" && path === "/api/buzzy/feedback/transcribe") {
    const pepper = feedbackPepper();
    if (!pepper) {
      setResponseStatus(event, 503);
      return { ok: false, error: "Feedback is not configured on this deployment.", code: "feedback_unavailable" };
    }
    if (queryValue(fullPath, "vocab")) {
      // 7318: "refuse a client vocab". A glossary in ASR is how a pure tone came
      // back as a phantom sentence; the feedback route has no vocabulary at all.
      setResponseStatus(event, 400);
      return { ok: false, error: "This route does not accept a vocabulary.", code: "vocab_not_allowed" };
    }
    const format = formatFromContentType(getHeader(event, "content-type"));
    if (format !== "wav") {
      setResponseStatus(event, 415);
      return { ok: false, error: "Record as WAV — the feedback transcriber needs the header to measure the clip.", code: "bad_audio_type" };
    }
    let audio: Uint8Array;
    try {
      audio = new Uint8Array(await event.req.arrayBuffer());
    } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "The recording could not be read.", code: "bad_audio" };
    }
    if (audio.byteLength < 1200) {
      setResponseStatus(event, 400);
      return { ok: false, error: "That recording was too short to hear anything.", code: "audio_too_short" };
    }
    if (audio.byteLength > ASR_MAX_BYTES) {
      setResponseStatus(event, 413);
      return { ok: false, error: "That recording is too long — keep it under a minute.", code: "audio_too_large" };
    }
    // Duration from the WAV header, not Content-Length. A 60 s cap that trusts a
    // header the client chooses is not a cap.
    const seconds = wavDurationSeconds(audio);
    if (seconds === null) {
      setResponseStatus(event, 415);
      return { ok: false, error: "That file is not a readable WAV.", code: "bad_audio" };
    }
    if (seconds > ASR_MAX_SECONDS) {
      setResponseStatus(event, 413);
      return { ok: false, error: `That clip is ${seconds.toFixed(0)}s — feedback audio is capped at ${ASR_MAX_SECONDS}s.`, code: "audio_too_long", seconds: Math.round(seconds * 10) / 10 };
    }
    // A silent clip never reaches the model: given nothing, it makes a sentence up
    // (pure zeros came back as "I'm going to be a doctor.", 2026-12-07). Nothing is
    // asked of anyone, so it is not counted against the hourly cap either.
    const level = wavLoudestLevel(audio);
    if (level !== null && level < SILENCE_LEVEL) {
      return { ok: true, text: "", heard: false, code: "no_speech" };
    }
    const headers = headersFromEvent(event);
    const hashed = anonIpHash(clientIp(headers), pepper);
    const sql = await getSql();
    // One durable hit row, then count including it. Two services share the
    // table, so the route cap is a route cap, not a per-process cap.
    const hit = (await sql`
      INSERT INTO buzzy_feedback_asr_hits (ip_hash) VALUES (${hashed}) RETURNING id
    `) as Array<{ id: number | string }>;
    const hitId = hit[0]?.id;
    const perIp = (await sql`
      SELECT count(*)::int AS n FROM buzzy_feedback_asr_hits
      WHERE ip_hash = ${hashed} AND created_at > now() - interval '1 hour'
    `) as Array<{ n: number }>;
    const whole = (await sql`
      SELECT count(*)::int AS n FROM buzzy_feedback_asr_hits
      WHERE created_at > now() - interval '1 hour'
    `) as Array<{ n: number }>;
    if ((perIp[0]?.n ?? 0) > ASR_PER_IP_HOUR || (whole[0]?.n ?? 0) > ASR_ROUTE_PER_HOUR) {
      if (hitId !== undefined) {
        await sql`DELETE FROM buzzy_feedback_asr_hits WHERE id = ${hitId}`;
      }
      setResponseStatus(event, 429);
      setResponseHeader(event, "Retry-After", "3600");
      return {
        ok: false,
        code: "rate_limited",
        error: "Too many voice notes from this connection — type the feedback or try again later.",
        retryAfter: 3600,
      };
    }
    try {
      // Empty vocabulary and no voice-metrics insert: nothing to attribute an
      // anonymous clip to, and no text of it is logged anywhere.
      const result = await transcribeAudio(audio, "wav", []);
      return { ok: true, text: result.text };
    } catch {
      setResponseStatus(event, 502);
      return { ok: false, error: "The transcriber did not answer — type your feedback instead.", code: "transcribe_failed" };
    }
  }

  // ── GET /api/buzzy/tools — the declared capability surface (BZ-F013) ────
  // Every tool the chat loop can execute, with its input/output contract,
  // sensitivity, cost class, side effects, permission need, verification and
  // failure behavior. The loop's allowlist IS this registry — a model
  // instruction alone mints nothing beyond it.
  if (method === "GET" && path === "/api/buzzy/tools") {
    return { tools: TOOL_REGISTRY };
  }

  // ── GET /api/buzzy/desktop-release — what /buzzy/download links to ──────
  // Public on purpose: the installer is a public GitHub release asset, and the
  // page that offers it is a front door, not a signed-in surface. No file is
  // copied or proxied here — the page links straight at GitHub, so the bytes
  // have exactly one home.
  if (method === "GET" && path === "/api/buzzy/desktop-release") {
    try {
      const release = await readDesktopRelease();
      setResponseHeader(event, "cache-control", "public, max-age=300");
      return release;
    } catch (err: any) {
      // A feed hiccup must not turn a download page into a lie: serve the last
      // good answer if we have one, otherwise say so and point at Releases.
      if (desktopCache) {
        setResponseHeader(event, "cache-control", "no-store");
        return { ...desktopCache.body, stale: true, error: String(err?.message ?? err) };
      }
      setResponseStatus(event, 503);
      return {
        error: "Could not read the release feed just now.",
        releasesUrl: DESKTOP_RELEASES_URL,
        feedUrl: `${DESKTOP_FEED_URL}/latest.yml`,
      };
    }
  }

  if (method === "GET" && path === "/api/buzzy/linux-release") {
    const result = await readLinuxRelease();
    setResponseStatus(event, result.status);
    setResponseHeader(event, "cache-control",
      result.status === 503 || "stale" in result.body ? "no-store" : "public, max-age=300");
    return result.body;
  }

  // ── GET /api/buzzy/models — open catalog (labels only; raw ids stay server-side) ──
  if (method === "GET" && path === "/api/buzzy/models") {
    const models = getModels().map((m) => ({ label: m.label, key: m.label }));
    return { models };
  }

  // Completion only: never repeats a picture analysis or sends anything outbound.
  if (method === "GET" && path.startsWith("/api/buzzy/picture-looks/")) {
    setResponseHeader(event, "Cache-Control", "no-store");
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required" };
    }
    const status = pictureLookStatus(user.id, path.slice("/api/buzzy/picture-looks/".length));
    if (!status) {
      setResponseStatus(event, 404);
      return { ok: false, error: "The picture analysis status is no longer available. Ask again to check the pictures." };
    }
    return {
      ok: true, pending: status.pending,
      ...(status.result ? { step: {
        kind: "skill", id: "skill:look", title: "Looked at your pictures",
        state: status.result.looks.length ? "done" : "failed", detail: pictureLookDetail(status.result),
      } } : {}),
    };
  }

  // ── GET /api/buzzy/context — how full is the window right now ──────
  // Cheap estimate from the stored turns + a fixed prompt/tool allowance.
  // The authoritative number comes back on every chat turn (response.context).
  if (method === "GET" && path === "/api/buzzy/context") {
    const qs = fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "";
    const params = new URLSearchParams(qs);
    const sessionId = params.get("sessionId");
    const jobId = params.get("jobId");
    const modelParam = params.get("model");
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    let rows: Array<{ content: string }> = [];
    try {
      rows = sessionId
        ? await sql`SELECT content FROM buzzy_chat_messages
            WHERE user_id = ${user.id} AND session_id = ${sessionId}
            ORDER BY created_at DESC LIMIT 60` as Array<{ content: string }>
        : jobId
          ? await sql`SELECT content FROM buzzy_chat_messages
              WHERE user_id = ${user.id} AND job_id = ${jobId}
              ORDER BY created_at DESC LIMIT 60` as Array<{ content: string }>
          : [];
    } catch { rows = []; }
    const label = modelParam || getModels()[0]?.label || "";
    // One total for the whole conversation, not the window of whichever model
    // answered last (see conversationWindowFor).
    const limit = conversationWindowFor();
    const chars = rows.reduce((acc, r) => acc + String(r.content || "").length, 0);
    const used =
      Math.ceil(chars / 4) + CONTEXT_TOOL_OVERHEAD_TOKENS + CONTEXT_PROMPT_OVERHEAD_TOKENS;
    return { ok: true, model: label, messages: rows.length, context: contextState(used, limit) };
  }

  // ── GET /api/buzzy/transcript — restore chat on reload (dogfood 10007) ──
  // Accepts jobId (legacy) or sessionId (new) as an alternative.
  if (method === "GET" && path === "/api/buzzy/transcript") {
    const qs = fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "";
    const params = new URLSearchParams(qs);
    const jobIdParam = params.get("jobId");
    const jobId = jobIdParam && jobIdParam !== "null" ? jobIdParam : null;
    const sessionIdParam = params.get("sessionId");
    const sessionId = sessionIdParam && sessionIdParam !== "null" ? sessionIdParam : null;
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    if (!sessionId && !jobId) {
      return { messages: [] };
    }
    const sql = await getSql();
    const rows = sessionId
      ? await sql`
          SELECT role, content, created_at FROM buzzy_chat_messages
          WHERE user_id = ${user.id} AND session_id = ${sessionId}
          ORDER BY created_at ASC LIMIT 50
        `
      : await sql`
          SELECT job_id, role, content, created_at FROM buzzy_chat_messages
          WHERE user_id = ${user.id} AND job_id = ${jobId}
          ORDER BY created_at ASC LIMIT 50
        `;
    // BZ-F004: resume at the server-confirmed state — restore the structured
    // Decisions (buzzy_user_memory) alongside the messages, so reopening a
    // job/session re-fills the Decisions box instead of showing it empty
    // until the next chat turn.
    let resolvedJobId = jobId;
    if (!resolvedJobId && sessionId) {
      const sj = await sql<{ job_id: string | null }>`
        SELECT job_id FROM buzzy_sessions
        WHERE id = ${sessionId} AND user_id = ${user.id} LIMIT 1
      `;
      resolvedJobId = sj[0]?.job_id ?? null;
    }
    const slots: Record<string, string> = {};
    if (resolvedJobId) {
      const slotRows = await sql<{ key: string; value: string }>`
        SELECT key, value FROM buzzy_user_memory
        WHERE user_id = ${user.id} AND job_id = ${resolvedJobId}
      `;
      const known = new Set([...STATEMENT_IDS, ...DEEPENING_IDS]);
      for (const r of slotRows) {
        if (known.has(r.key) && typeof r.value === "string" && r.value.trim()) {
          slots[r.key] = r.value;
        }
      }
    }
    // Which of the person's Zilla agents this conversation belongs to (null: BeeZilla's
    // own), so reopening it from History can carry on as that agent.
    let agentId: string | null = null;
    if (sessionId) {
      try {
        const ag = await sql<{ agent_id: string | null }>`
          SELECT agent_id FROM buzzy_sessions WHERE id = ${sessionId} AND user_id = ${user.id} LIMIT 1
        `;
        agentId = typeof ag[0]?.agent_id === "string" ? ag[0].agent_id : null;
      } catch { agentId = null; }
    }
    // The pictures they added to this conversation (Talk's paperclip, 0073), newest first:
    // reopened from History, "make this photo 3D" still means that photo.
    let pictures: number[] = [];
    if (sessionId) {
      try { pictures = await conversationPictures(sql, user.id, sessionId); }
      catch { /* an older schema: the conversation still opens */ }
    }
    const messages = rows.map((r) => ({
      jobId: ("job_id" in r && typeof r.job_id === "string") ? r.job_id : null,
      role: String(r.role),
      content: r.content,
      createdAt: r.created_at,
    }));
    // What the bots said to each other in it (agentTalk.ts), each with the reply it was asked for:
    // the conversation shows it there again, with both bots' faces (owner, 2026-11-30).
    const talks = sessionId ? await talksIn(sql, user.id, sessionId) : [];
    return {
      messages: talks.length ? attachTalks(messages, talks) : messages,
      slots,
      agentId,
      pictures,
    };
  }

  // ── POST /api/buzzy/transcribe — session-gated ───────────────────────
  // Server-side ASR so Firefox and Brave can talk at all: Firefox ships no
  // SpeechRecognition and Brave only returns service-not-allowed from it.
  // The page posts a raw 16 kHz mono WAV clip; the audio model does the
  // listening, on the same gateway and key as the voice lane.
  if (method === "POST" && path === "/api/buzzy/transcribe") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const format = formatFromContentType(getHeader(event, "content-type"));
    if (!format) {
      setResponseStatus(event, 415);
      return {
        ok: false,
        error: "Send the clip as audio/wav, audio/mpeg, audio/webm or audio/ogg.",
        code: "bad_audio_type",
      };
    }
    let audio: Uint8Array;
    try {
      audio = new Uint8Array(await event.req.arrayBuffer());
    } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "The recording could not be read.", code: "bad_audio" };
    }
    if (audio.byteLength < 1200) {
      setResponseStatus(event, 400);
      return { ok: false, error: "That recording was too short to hear anything.", code: "audio_too_short" };
    }
    if (audio.byteLength > ASR_MAX_BYTES) {
      setResponseStatus(event, 413);
      return { ok: false, error: "That recording is too long — keep it under a minute.", code: "audio_too_large" };
    }
    // BZ-22 — proper nouns. The model joins and mis-spells names it has no
    // reason to know ("Honey Crumb" → "Honeycrumb", measured 2/2). The fix is a
    // post-hoc rewrite over a vocabulary built from names this owner actually
    // uses, never a prompt glossary: a glossary primes the model into hearing
    // the words on silence (asr.ts carries the measurement).
    const vocab: string[] = [];
    const addVocab = (raw: unknown, minSquash = 3) => {
      for (const term of normalizeVocab(raw, minSquash)) {
        if (!vocab.some((v) => v.toLowerCase() === term.toLowerCase())) vocab.push(term);
      }
    };
    // Most specific first: what the page sent, then the job this turn is about.
    addVocab(queryValue(fullPath, "vocab"));
    const asrJobId = queryValue(fullPath, "jobId");
    try {
      const vocabSql = await getSql();
      if (asrJobId) {
        const jobRows = (await vocabSql`
          SELECT j.title, c.name AS company_name
          FROM buzzy_jobs j
          LEFT JOIN buzzy_companies c ON c.id = j.company_id AND c.user_id = j.user_id
          WHERE j.id = ${asrJobId} AND j.user_id = ${user.id}
          LIMIT 1
        `) as Array<{ title?: string | null; company_name?: string | null }>;
        addVocab(jobRows[0]?.company_name);
        addVocab(jobRows[0]?.title);
      }
      // Then the owner's own recent names. 5-char floor: a one-word job title
      // like "Test" is a common word, and canonicalising every "test" in a
      // transcript is noise, not a correction.
      const titleRows = (await vocabSql`
        SELECT title AS term FROM buzzy_jobs
        WHERE user_id = ${user.id} AND title IS NOT NULL AND length(title) >= 5
        ORDER BY updated_at DESC LIMIT 20
      `) as Array<{ term?: string | null }>;
      for (const r of titleRows) addVocab(r.term, 5);
      const companyRows = (await vocabSql`
        SELECT name AS term FROM buzzy_companies
        WHERE user_id = ${user.id} AND name IS NOT NULL AND length(name) >= 5
        ORDER BY updated_at DESC LIMIT 10
      `) as Array<{ term?: string | null }>;
      for (const r of companyRows) addVocab(r.term, 5);
    } catch {
      // A vocabulary is an improvement, never a precondition: if the read
      // fails, transcribe with what we have.
    }
    // The product's own coinages, which no owner can be expected to have typed.
    addVocab(["Honey Drops"]);
    // partial=1: a live guess at the words while the person is still talking (the
    // recorder lane shows it in the field, talk.html liveWords). Only a turn's final
    // clip is a time-to-transcript number, so guesses are not recorded.
    const partial = queryValue(fullPath, "partial") === "1";
    try {
      const r = await (partial ? transcribeAudio : transcribeFirst)(audio, format, vocab);
      // Time to transcript is a product number, not a log line. Recorded with
      // lane "asr" so ops can tell the browser recognizer apart from this path.
      if (!partial) {
        const sql = await getSql();
        await recordVoiceMetrics(sql, {
          userId: user.id,
          source: "server",
          mode: "voice",
          model: r.model,
          asrMs: r.ms,
          lane: "asr",
        });
      }
      return { ok: true, text: r.text, ms: r.ms, model: r.model };
    } catch (e) {
      // Dec 29 incident (#20315): a gateway key at its spend limit answers
      // with the provider's raw JSON, and the dictation line showed it
      // verbatim. The raw exception message never goes out — asr.ts
      // classifies the failure (outage / busy / invalid audio) into a
      // person-facing sentence, and transcribeErrorPayload maps it to the
      // status + code. Everything unclassified gets one fixed sentence; the
      // detail stays in the log.
      console.error("[buzzy/transcribe] failed:", e instanceof Error ? e.message : e);
      const payload = transcribeErrorPayload(e);
      setResponseStatus(event, payload.httpStatus);
      return { ok: false, error: payload.error, code: payload.code };
    }
  }

  // ── /api/buzzy/deal-memo — start a CR-9 run, poll it, read the files ───
  // Same shape as the video lane: the run is detached in this process, the row
  // is the truth, and the page polls until the files are stored. A run that was
  // interrupted by a redeploy reads "interrupted, nothing charged" — the reaper
  // (scripts/deal-memo-reaper.mjs) writes that at boot, never the runner.
  if (path === "/api/buzzy/deal-memo" || path.startsWith("/api/buzzy/deal-memo/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const jobId = path.startsWith("/api/buzzy/deal-memo/") ? (path.split("/").pop() || "") : "";

    if (method === "GET" && !jobId) {
      const sql = await getSql();
      return {
        ok: true,
        configured: dealMemoConfigured() && Boolean(dealMemoRecipeHash()),
        used: await dealMemoJobsToday(
          <T = Record<string, unknown>>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []),
          user.id,
        ),
      };
    }

    if (method === "GET" && jobId) {
      const sql = await getSql();
      const view = await readDealMemoJob(
        <T = Record<string, unknown>>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []),
        { userId: user.id, jobId },
      );
      // 404 either way: whether another person's run exists is not this
      // caller's business.
      if (!view) {
        setResponseStatus(event, 404);
        return { ok: false, error: "No such deal-memo run.", code: "not_found" };
      }
      const summary = (view.job.summary ?? null) as Record<string, unknown> | null;
      // The runner writes `summary.charge` as its LAST step, after the row is
      // already visible as `done` (the debit runs detached, and only a done row
      // may be charged). So `state === "done"` is not the same thing as "the
      // charge settled": a poll in that window must be able to tell "not settled
      // yet" from "nothing charged, for a reason", or the card paints
      // "Nothing charged" over a debit that lands a moment later (room 7888).
      const chargeNote =
        summary && typeof summary.charge === "object" && summary.charge
          ? (summary.charge as Record<string, unknown>)
          : null;
      return {
        ok: true,
        jobId: view.job.job_id,
        state: view.job.state,
        message: view.job.message,
        // Fixed by finishDealMemoJob / the reaper; the card must be able to say
        // the promise out loud without composing it. `chargedCents` is the E
        // field (cents, always 0 for this lane); `chargedDrops` is what the
        // Honey Drops ledger actually moved in phase F.
        chargedCents: Number(view.job.charged_cents ?? 0),
        chargedDrops: Number(view.job.charged_drops ?? 0),
        // True once ANY settlement note exists — including a true free run, which
        // the runner records with reason `free`. False means "no charge decision
        // has been written yet", which the poll treats as "keep asking".
        chargeSettled: chargeNote !== null,
        // The server's own sentence for a run that did not move money for a
        // reason (insufficient, no wallet, an unreadable price). Null on a true
        // free run: the card says "Nothing charged" by itself and the two must
        // not read the same to the person paying (room 7886).
        chargeLine:
          !chargeNote || chargeNote.reason === "free" || typeof chargeNote.line !== "string"
            ? null
            : chargeNote.line,
        stages: view.stages.map((s) => ({ key: s.stage_key, label: s.label, state: s.state, note: s.note })),
        files: view.files,
        summary,
      };
    }

    if (method === "POST" && !jobId) {
      let body: Record<string, unknown> = {};
      try {
        body = (await event.req.json()) as Record<string, unknown>;
      } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send the loan request as JSON.", code: "bad_body" };
      }
      const raw = (body.loan ?? {}) as Record<string, unknown>;
      const int = (v: unknown): number | null =>
        typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
      const loanAmountCents = int(raw.loanAmountCents);
      const noteRateBp = int(raw.noteRateBp);
      const amortizationYears = int(raw.amortizationYears);
      const termYears = int(raw.termYears);
      const asOf = typeof raw.asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.asOf) ? raw.asOf : null;
      if (!loanAmountCents || !noteRateBp || !amortizationYears || !termYears || !asOf) {
        setResponseStatus(event, 400);
        return {
          ok: false,
          error: "The loan request needs loanAmountCents, noteRateBp, amortizationYears, termYears and asOf.",
          code: "loan_incomplete",
        };
      }
      // The recipe hash is configuration, never a client choice: a caller must
      // not point this lane at a different sealed bundle, because
      // loadDealMemoMethod will open whatever hash it is given if the KEK can.
      // The chat path already uses dealMemoRecipeHash(); this path now does
      // the same, via one pure decision function the tests can reach. Accept
      // either placement a caller might have used (top level or inside loan).
      const recipeHash = dealMemoRecipeHash();
      const refusal = dealMemoRecipeRefusal(recipeHash, [body.recipeHash, raw.recipeHash]);
      if (refusal === "not_configured") {
        setResponseStatus(event, 503);
        return { ok: false, error: "No deal-memo recipe is published on this deployment.", code: "not_configured" };
      }
      if (refusal === "recipe_fixed") {
        setResponseStatus(event, 400);
        return {
          ok: false,
          error: "This lane runs the published deal-memo recipe; recipeHash is not a client choice.",
          code: "recipe_fixed",
        };
      }
      if (!recipeHash) {
        // Unreachable through dealMemoRecipeRefusal, but keeps the type real.
        setResponseStatus(event, 503);
        return { ok: false, error: "No deal-memo recipe is published on this deployment.", code: "not_configured" };
      }
      const askingPriceCents = int(raw.askingPriceCents);
      const started = await startDealMemoRun({
        userId: user.id,
        recipeHash,
        loan: {
          loanAmountCents,
          noteRateBp,
          amortizationYears,
          termYears,
          askingPriceCents: askingPriceCents ?? null,
          asOf,
          purpose: typeof raw.purpose === "string" ? raw.purpose.slice(0, 40) : undefined,
        } satisfies DealMemoLoanRequest,
        memoFormat: typeof body.memoFormat === "string" ? body.memoFormat.slice(0, 60) : undefined,
      });
      if (!started.ok) {
        setResponseStatus(event, started.code === "input_required" ? 400 : 503);
        return started;
      }
      return { ok: true, jobId: started.jobId, state: "queued" };
    }

    setResponseStatus(event, 405);
    return { ok: false, error: "Use GET to read a run or POST to start one.", code: "method_not_allowed" };
  }

  // ── /api/buzzy/video — start a video recipe, poll it, keep the mp4 ─────
  // The kit takes minutes per render, so this is a task API exactly like 3D:
  // the chat turn starts the job and the page polls this route until the files
  // are stored. Ownership is checked against buzzy_video_jobs on every poll —
  // the kit's token can read ANY job, so a kit job id alone proves nothing.
  if (path === "/api/buzzy/video" || path.startsWith("/api/buzzy/video/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const kitJobId = path.startsWith("/api/buzzy/video/") ? (path.split("/").pop() || "") : "";

    if (method === "GET" && !kitJobId) {
      return {
        ok: true,
        configured: videoConfigured(),
        // Real video (clip.ts): footage of what the person describes.
        realVideo: clipConfigured(),
        // One flat cap for every plan (room 6615). The page shows this number,
        // so it must be the same one the chat turn enforces.
        dailyLimit: videoDailyLimit(),
        used: await videoJobsToday(user.id),
        recipes: VIDEO_RECIPES,
      };
    }
    // ── Start a real video from the Idea Board (a video card) ──────────────
    // { prompt, pictureId?, aspect?, seconds?, privacy? } → { jobId }; the page then
    // polls GET /api/buzzy/video/<jobId> exactly as for a video the chat started.
    // Same rules as the chat turn: Lockdown sends nothing, one flat daily cap, the
    // picture must be the person's own, and ownership is recorded before the id
    // leaves the server.
    if (method === "POST" && !kitJobId) {
      let body: Record<string, unknown> = {};
      try {
        body = (await event.req.json()) as Record<string, unknown>;
      } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON: { prompt, pictureId? }.", code: "bad_json" };
      }
      if (!body || typeof body !== "object") body = {};
      const sqlStart = await getSql();
      if (body.privacy === "lockdown" || (await lockdownOn(sqlStart, user.id))) {
        setResponseStatus(event, 403);
        return { ok: false, error: "Videos are off in Lockdown — nothing leaves BeeZilla.", code: "lockdown" };
      }
      if (!clipConfigured()) {
        setResponseStatus(event, 503);
        return { ok: false, error: "Real video isn't switched on here yet.", code: "not_configured" };
      }
      const limit = videoDailyLimit();
      if ((await videoJobsToday(user.id)) >= limit) {
        setResponseStatus(event, 429);
        return { ok: false, error: `Today's ${limit}-video limit is used up — it resets tomorrow.`, code: "daily_limit" };
      }
      const scene = String(body.prompt ?? "").replace(/\s+/g, " ").trim().slice(0, 1500);
      const pictureId = Number(body.pictureId);
      let firstFrame: string | null = null;
      if (body.pictureId != null && body.pictureId !== "") {
        firstFrame = Number.isSafeInteger(pictureId) && pictureId > 0 ? await clipFirstFrame(user.id, pictureId) : null;
        if (!firstFrame) {
          setResponseStatus(event, 400);
          return { ok: false, error: "That picture can't start a video — it has to be one of yours, a PNG, JPEG, WebP or GIF under 8 MB.", code: "bad_picture" };
        }
      }
      if (!scene && !firstFrame) {
        setResponseStatus(event, 400);
        return { ok: false, error: "Say what the video should show.", code: "needs_words" };
      }
      const aspect = body.aspect === "9:16" || body.aspect === "1:1" ? body.aspect : "16:9";
      const seconds = Number(body.seconds);
      const started = await createClipJob(user.id, {
        scene,
        aspect,
        seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined,
        firstFrame: firstFrame ?? undefined,
      }, limit);
      if (!started.ok) {
        setResponseStatus(
          event,
          started.code === "not_configured" ? 503 : started.code === "busy" || started.code === "daily_limit" ? 429 : started.code === "invalid_input" || started.code === "no_words" ? 400 : 502,
        );
        return { ok: false, error: started.error, code: started.code, retryable: Boolean(started.retryable) };
      }
      return { ok: true, jobId: started.jobId, state: started.state, etaMinutes: started.etaMinutes, seconds: started.seconds };
    }
    if (method !== "GET") {
      setResponseStatus(event, 405);
      return { ok: false, error: "Use GET to read a job, or POST to start a real video.", code: "method_not_allowed" };
    }
    if (!kitJobId) {
      setResponseStatus(event, 400);
      return { ok: false, error: "Which job?", code: "no_job" };
    }
    // 404, not 403: whether some other person's job exists is not this caller's
    // business.
    if (!(await videoJobOwnedBy(user.id, kitJobId))) {
      setResponseStatus(event, 404);
      return { ok: false, error: "No such video job.", code: "not_found" };
    }

    // A real video (clip.ts): its own provider, the same answers as a kit job.
    if (isClipJob(kitJobId)) {
      const looked = await pollClipJob(user.id, kitJobId);
      // Still being made: the server keeps following it too (a restart lost its follower).
      if (!looked.over) followClipJob(user.id, kitJobId);
      setResponseStatus(event, looked.status);
      return looked.body;
    }

    const job = await readVideoJob(kitJobId);
    if (!job.ok) {
      // A queue that is full is temporary; a rejected token is not.
      setResponseStatus(event, job.code === "not_configured" ? 503 : job.retryable ? 503 : 502);
      return { ok: false, error: job.error, code: job.code, retryable: Boolean(job.retryable) };
    }
    const state = await recordPolledVideoState(noteVideoState, kitJobId, job);
    if (job.state === "done" && state === "failed") {
      return { ok: true, jobId: kitJobId, state: "failed", message: "The render finished but produced no video file. Nothing was charged." };
    }

    if (job.state === "failed") {
      return { ok: true, jobId: kitJobId, state: "failed", message: job.message || "The render failed. Nothing was charged." };
    }
    if (job.state !== "done") {
      // `attempt` lets the page say "second try" instead of a countdown that quietly
      // restarted: the kit re-renders a video that failed its own check.
      return { ok: true, jobId: kitJobId, state: job.state, etaMinutes: job.etaMinutes, message: job.message, attempt: job.attempt };
    }

    // Done: pull the three outputs that matter and put them on the same asset
    // shelf as every other file. Content-addressed, so a second poll (two tabs,
    // a reload) stores nothing twice. `files` is an object keyed by role
    // ({video, thumbnail, post}) — the kit names each file after the recipe, so
    // the role is the only key that is stable across all five.
    if (!job.files?.video) {
      return { ok: true, jobId: kitJobId, state: "failed", message: "The render finished but produced no video file. Nothing was charged." };
    }
    const pick = { video: job.files.video, thumb: job.files.thumbnail, postText: job.files.post };
    const stem = `video-${kitJobId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24)}`;
    const got = await fetchVideoFile(kitJobId, pick.video);
    if (!got.ok) {
      setResponseStatus(event, 502);
      return { ok: false, error: got.error, code: got.code };
    }
    const stored = await storeVideoAsset(user.id, got.bytes, `${stem}.mp4`, got.contentType || "video/mp4");
    const out: Record<string, unknown> = {
      ok: true,
      jobId: kitJobId,
      state: "done",
      video: {
        id: stored.id,
        url: `/api/buzzy/assets/${stored.id}`,
        name: `${stem}.mp4`,
        bytes: stored.bytes,
        type: "video/mp4",
      },
      // Shane's rule for every generated asset, on the asset itself: the person
      // is told this was made by AI before they post it anywhere.
      // The kit's own notice, word for word (recipes/*.recipe.json → review_notice),
      // so the product and the render agree on what the person is told.
      reviewNote: "Review before posting - this video was made with AI",
    };
    if (pick.thumb) {
      const thumb = await fetchVideoFile(kitJobId, pick.thumb);
      if (thumb.ok) {
        const t = await storeVideoAsset(user.id, thumb.bytes, `${stem}${pick.thumb.match(/\.\w+$/)?.[0] || ".jpg"}`, thumb.contentType);
        out.thumbnail = { id: t.id, url: `/api/buzzy/assets/${t.id}`, bytes: t.bytes, type: thumb.contentType };
      }
    }
    if (pick.postText) {
      const txt = await fetchVideoFile(kitJobId, pick.postText);
      if (txt.ok) {
        // The post text is short by design; anything longer is not a caption and
        // is not worth an asset row.
        const text = txt.bytes.toString("utf8").slice(0, 4000);
        const t = await storeVideoAsset(user.id, Buffer.from(text, "utf8"), `${stem}.txt`, "text/plain; charset=utf-8");
        out.postText = text;
        out.postTextAsset = { id: t.id, url: `/api/buzzy/assets/${t.id}` };
      }
    }
    return out;
  }

  // The words that asked for a 3D model follow it from step to step (shape → paint),
  // so the finished file is still tagged with them and filed with its conversation.
  const carryAsk = (from: string, to: string, userId: string) => {
    const asked = recallPrompt("3d:" + from, userId);
    if (asked) rememberPrompt("3d:" + to, { userId, prompt: asked.prompt, sessionId: asked.sessionId });
  };
  // ── /api/buzzy/model3d — make a 3D model, poll it, keep the .glb ──────
  // Two calls because generation outlives a proxy's patience: POST creates the
  // task, GET polls it. The poll also moves the job along (models3d.ts): a shape made
  // from words gets its paint next, a model that came back bare is painted again, and
  // the .glb is stored the first time the last step is done. When a step starts the
  // answer carries `next` — the id to poll from then on — and `stage`, what it is doing.
  if (path === "/api/buzzy/model3d" || path.startsWith("/api/buzzy/model3d/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const taskId = path.startsWith("/api/buzzy/model3d/") ? decodeURIComponent(path.split("/").pop()!) : "";

    if (method === "GET" && !taskId) return { ok: true, configured: threeDConfigured() };

    if (method === "GET" && taskId) {
      const job = parseJobId(taskId);
      // Only the person who started a job may poll it (and keep its file): its owner is on
      // record (buzzy_model3d_jobs, 0072); an unknown job is nobody's.
      if (!job || (await jobOwner(job.meshyId)) !== user.id) {
        setResponseStatus(event, 404);
        return { ok: false, error: "No such 3D model.", code: "not_found" };
      }
      // Finished already (this tab, another one, or the page back for the FBX copy): the
      // same answer, without asking Meshy again — a hiccup there never hides a kept file.
      const key = `${user.id}:${taskId}`;
      forgetOldModels(Date.now());
      const kept = finishedModels.get(key);
      if (kept) return withCompanion(key, kept.body);
      const state = await readModelTask(taskId);
      if (!state) {
        setResponseStatus(event, 503);
        return { ok: false, error: "No 3D provider is configured.", code: "not_configured" };
      }
      if (state.status !== "SUCCEEDED" || !state.glbUrl) {
        const stage = job.kind === "txt" || job.kind === "legacy" ? "Shaping the model" : job.kind === "ref" ? "Painting the textures" : job.kind === "rtx" ? "Painting it again" : "Building the model from your picture";
        return { ok: true, taskId, status: state.status, progress: state.progress, stage, error: state.error };
      }
      const sqlJob = await getSql();
      // The next step starts only while the account allows outside makers: switched to
      // Lockdown mid-job, it waits (the request is not standing permission). When the
      // setting can't be read, nothing is started either: the poll asks again.
      const privacyNow = async (): Promise<"lockdown" | "open" | "unknown"> => {
        try {
          const pm = await sqlJob<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${user.id} LIMIT 1`;
          return pm[0]?.mode === "lockdown" ? "lockdown" : "open";
        } catch { return "unknown"; }
      };
      const paused = { ok: true, taskId, status: "PAUSED", progress: 100, stage: "Paused while Lockdown is on — switch privacy back to finish it" };
      const checking = { ok: true, taskId, status: "IN_PROGRESS", progress: 100, stage: "Checking your privacy setting before the next step" };
      const busy = { ok: true, taskId, status: "IN_PROGRESS", progress: 100, stage: "Checking the next step" };
      const failedStep = (next: { code: string; error: string }) => {
        setResponseStatus(event, next.code === "no_credits" ? 402 : 502);
        return { ok: false, error: next.error, code: next.code };
      };
      // A repaint uses the person's own picture, read by its Library id (never kept in memory).
      const loadPicture = async (id: number) => {
        try {
          const rows = await sqlJob<{ body: Uint8Array; content_type: string | null }>`
            SELECT body, content_type FROM buzzy_assets WHERE user_id = ${user.id} AND id = ${id} LIMIT 1`;
          const r = rows[0];
          if (!r || !/^image\/(?:png|jpe?g|webp)$/i.test(String(r.content_type || "")) || r.body.byteLength > 20 * 1024 * 1024) return null;
          return `data:${r.content_type};base64,${Buffer.from(r.body).toString("base64")}`;
        } catch { return null; }
      };
      // The shape from words is done: paint it (Text to 3D refine) before anything is kept.
      if (job.kind === "txt" || job.kind === "legacy") {
        const pv = await privacyNow();
        if (pv === "lockdown") return paused;
        if (pv === "unknown") return checking;
        const next = await nextStep(job.kind === "legacy" ? `txt.${job.meshyId}` : taskId, user.id, "shape-done");
        if (next && next.ok && "pending" in next) return { ok: true, taskId, status: "IN_PROGRESS", progress: 100, stage: "Starting the paint" };
        if (next && next.ok) {
          carryAsk(taskId, next.taskId, user.id);
          return { ok: true, taskId, next: next.taskId, status: "IN_PROGRESS", progress: 0, stage: next.label };
        }
        if (next && next.code === "busy") return busy;
        if (next) return failedStep(next);
      }
      let finishing = finishingModels.get(key);
      if (!finishing) {
        finishing = (async (): Promise<ModelAnswer> => {
          // Known to be bare and waiting for privacy to allow the repaint: asked first, so a
          // tab left open in Lockdown doesn't fetch the whole model on every poll.
          if (bareWaiting.has(key) && job.kind !== "rtx") {
            const pv = await privacyNow();
            if (pv === "lockdown") return { status: 200, body: paused };
            if (pv === "unknown") return { status: 200, body: checking };
            bareWaiting.delete(key);
          }
          const bytes = await fetchModel(state.glbUrl!);
          if (!bytes) return { status: 502, body: { ok: false, error: "Meshy finished but the file could not be fetched.", code: "download_failed" } };
          // A model with no texture is not finished: paint it again from the same picture or
          // words, once (testers: "kinda disappointing and textureless").
          const look = glbSummary(bytes);
          const bareModel = look.ok && look.texturedMaterials === 0 && look.images === 0;
          let warning = "";
          if (bareModel) {
            if (job.kind !== "rtx") {
              const pv = await privacyNow();
              if (pv !== "open") bareWaiting.set(key, Date.now());
              if (pv === "lockdown") return { status: 200, body: paused };
              if (pv === "unknown") return { status: 200, body: checking };
            }
            const again = await nextStep(taskId, user.id, "bare", loadPicture);
            if (again && again.ok && "pending" in again) return { status: 200, body: { ok: true, taskId, status: "IN_PROGRESS", progress: 100, stage: "Starting the repaint" } };
            if (again && again.ok) {
              carryAsk(taskId, again.taskId, user.id);
              return { status: 200, body: { ok: true, taskId, next: again.taskId, status: "IN_PROGRESS", progress: 0, stage: again.label } };
            }
            if (again && again.code === "busy") return { status: 200, body: busy };
            // It stays bare (already repainted once, or the repaint was refused): kept, and said.
            warning = again
              ? `This model came back without colour, and painting it again failed: ${again.error}`
              : "This model came back without colour, even after painting it again.";
          }
          const name = `model-${job.meshyId.slice(0, 8)}.glb`;
          const stored = await storeModel(user.id, bytes, name);
          if (!stored) return { status: 502, body: { ok: false, error: "Meshy finished but the file could not be kept.", code: "store_failed" } };
          // The quad mesh as FBX too (glTF holds only triangles), for editing in Blender:
          // fetched in the background, once; the .glb doesn't wait for it.
          if (state.fbxUrl) fetchCompanion(key, user.id, state.fbxUrl, `model-${job.meshyId.slice(0, 8)}.fbx`);
          if (!stored.duplicate) {
            // Tag the model from the words that asked for it (kept since the turn started it).
            const asked = recallPrompt("3d:" + taskId, user.id);
            if (asked?.sessionId) {
              try {
                await sqlJob`UPDATE buzzy_assets SET session_id = ${asked.sessionId} WHERE user_id = ${user.id} AND id = ${stored.id}`;
              } catch { /* older schema: the link is a bonus */ }
            }
            void enrichLater(sqlJob, user.id, stored.id, { prompt: asked?.prompt || "", filename: name, contentType: "model/gltf-binary" });
          }
          const body: Record<string, unknown> = {
            ok: true,
            taskId,
            status: "SUCCEEDED",
            progress: 100,
            thumbnail: state.thumbnailUrl,
            ...(state.thumbnailUrls ? { views: state.thumbnailUrls } : {}),
            model: look.ok ? { faces: look.triangles, textured: !bareModel, maps: look.images, uvs: look.hasUvs } : undefined,
            ...(warning ? { warning } : {}),
            asset: { id: stored.id, url: `/api/buzzy/assets/${stored.id}`, name, bytes: stored.bytes, type: "model/gltf-binary" },
            duplicate: stored.duplicate,
          };
          finishedModels.set(key, { at: Date.now(), body });
          return { status: 200, body };
        })().finally(() => finishingModels.delete(key));
        finishingModels.set(key, finishing);
      }
      const answer = await finishing;
      if (answer.status !== 200) setResponseStatus(event, answer.status);
      return answer.body.asset ? withCompanion(key, answer.body) : answer.body;
    }

    if (method === "POST" && !taskId) {
      let body: { prompt?: string } = {};
      try {
        body = (await event.req.json()) as { prompt?: string };
      } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON: { prompt }.", code: "bad_json" };
      }
      const r = await createModelTask(String(body.prompt || ""), user.id);
      if (!r.ok) {
        setResponseStatus(event, r.code === "not_configured" ? 503 : r.code === "no_credits" ? 402 : 502);
        return { ok: false, error: r.error, code: r.code };
      }
      return { ok: true, taskId: r.taskId, status: "PENDING" };
    }

    setResponseStatus(event, 405);
    return { ok: false, error: "Use POST to start, GET to poll.", code: "method_not_allowed" };
  }

  // ── POST /api/buzzy/music — make a piece of music, keep it in the chat ──
  // The result lands in the asset shelf and is returned in the same shape the
  // chat's media card already renders, so it plays and downloads like any other
  // file the conversation produced.
  if (path === "/api/buzzy/music") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    if (method === "GET") return { ok: true, configured: musicConfigured() };
    if (method !== "POST") {
      setResponseStatus(event, 405);
      return { ok: false, error: "Use POST.", code: "method_not_allowed" };
    }
    let body: { prompt?: string; seconds?: number } = {};
    try {
      body = (await event.req.json()) as { prompt?: string; seconds?: number };
    } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "Send JSON: { prompt, seconds }.", code: "bad_json" };
    }
    const r = await makeSong(user.id, String(body.prompt || ""), (Number(body.seconds) || 20) * 1000);
    if (!r.ok) {
      // 402 is the account's plan, not the caller's mistake — keep that status.
      setResponseStatus(
        event,
        r.code === "plan_required" || r.code === "paid_plan_required"
          ? 402
          : r.code === "quota_exhausted"
            ? 429
            : r.code === "not_configured"
              ? 503
              : 502,
      );
      return { ok: false, error: r.error, code: r.code };
    }
    const stored = await storeSong(user.id, r);
    return {
      ok: true,
      asset: {
        id: stored.id,
        url: `/api/buzzy/assets/${stored.id}`,
        name: r.file,
        title: r.title,
        bytes: stored.bytes,
        type: "audio/mpeg",
      },
      duplicate: stored.duplicate,
    };
  }

  // A dropped external picture becomes a Library asset, just like a file upload,
  // so the board's existing picture/vision pipeline can read it.
  if (method === "POST" && path === "/api/buzzy/assets/import-picture") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const body = await event.req.json().catch(() => null) as { url?: unknown; privacy?: unknown } | null;
    if (body?.privacy === "lockdown" || await lockdownOn(sql, user.id)) {
      setResponseStatus(event, 403);
      return { ok: false, code: "lockdown", error: "Picture links are not fetched in Lockdown. The link is kept on the board." };
    }
    const picture = await fetchBoardPicture(typeof body?.url === "string" ? body.url : "");
    if (!picture.ok) {
      setResponseStatus(event, 400);
      return picture;
    }
    const stored = await storeImage(user.id, picture.bytes, picture.filename, picture.contentType);
    return { ok: true, id: stored.id, contentType: picture.contentType };
  }

  // ── POST /api/buzzy/assets — one file of a bulk upload ───────────────
  // The unit a person actually has is a folder: a skills corpus is markdown
  // plus thousands of images. The page walks the folder and posts files one at
  // a time, so an interrupted run resumes instead of re-sending everything.
  // Content-addressed server-side: the body is hashed here, never trusted from
  // the client, and a repeat upload of the same bytes returns the existing row.
  if (method === "POST" && path === "/api/buzzy/assets") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    // x-bz-path carries the folder-relative name; it is display metadata only,
    // so sanitise hard and never use it to touch the filesystem.
    const rawPath = (getHeader(event, "x-bz-path") || getHeader(event, "x-bz-filename") || "")
      .trim()
      .slice(0, 400);
    const relPath = rawPath
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .split("/")
      .filter((seg) => seg && seg !== "." && seg !== "..")
      .join("/");
    if (!relPath) {
      setResponseStatus(event, 400);
      return { ok: false, error: "Give the file a name (x-bz-path).", code: "path_required" };
    }
    let body: Uint8Array;
    try {
      body = new Uint8Array(await event.req.arrayBuffer());
    } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "The file could not be read.", code: "bad_file" };
    }
    if (body.byteLength === 0) {
      setResponseStatus(event, 400);
      return { ok: false, error: "That file is empty.", code: "empty_file" };
    }
    if (body.byteLength > ASSET_MAX_BYTES) {
      setResponseStatus(event, 413);
      return {
        ok: false,
        error: `That file is ${(body.byteLength / 1048576).toFixed(1)} MB — the limit is ${ASSET_MAX_BYTES / 1048576} MB.`,
        code: "file_too_large",
      };
    }
    // x-bz-role binds the file to a deal-memo input. When it is present the
    // upload is checked against that role's allowlist (magic bytes, not the
    // extension) and a photo has its metadata removed BEFORE hashing — so the
    // sha256 describes exactly the bytes that get stored.
    const rawRole = (getHeader(event, "x-bz-role") || "").trim();
    let storedRelPath = relPath;
    let storedBody = body;
    let storedSha: string;
    let roleEcho: string | null = null;
    let stripped: string[] = [];
    if (rawRole) {
      if (!isDealRole(rawRole)) {
        setResponseStatus(event, 400);
        return { ok: false, error: `Unknown role "${rawRole.slice(0, 24)}".`, code: "bad_role", roles: Object.keys(DEAL_ROLES) };
      }
      const bound = bindRole({ role: rawRole, filename: relPath, bytes: body });
      if (!bound.ok) {
        setResponseStatus(event, bound.code === "file_too_large" ? 413 : 400);
        return { ok: false, error: bound.message, code: bound.code, role: rawRole };
      }
      if (rawRole === "photos") {
        const photo = readPhoto(body, bound.kind);
        storedBody = photo.bytes;
        storedSha = photo.sha256;
        stripped = photo.removed;
      } else {
        storedSha = bound.sha256;
      }
      storedRelPath = `deals/${rawRole}/${relPath}`;
      roleEcho = rawRole;
    } else {
      storedSha = createHash("sha256").update(body).digest("hex");
    }
    const sha256 = storedSha;
    const body2 = storedBody;
    const filename = relPath.split("/").pop() || relPath;
    const headerType = (getHeader(event, "content-type") || "").slice(0, 120);
    // A role-bound upload is labelled by what its bytes ARE: the browser's guess
    // from the extension is how a renamed file carries a lie into storage and
    // back out on download. Legacy (role-less) uploads keep their old label.
    const contentType = rawRole
      ? contentTypeForKind(sniffKind(body2), rawRole)
      : headerType || "application/octet-stream";
    const sql = await getSql();
    const inserted = await sql<{ id: number; rel_path: string }>`
      INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
      VALUES (${user.id}, ${sha256}, ${filename}, ${storedRelPath}, ${contentType}, ${body2.byteLength}, ${Buffer.from(body2)})
      ON CONFLICT (user_id, sha256) DO NOTHING
      RETURNING id, rel_path
    `;
    if (!inserted.length) {
      // Same bytes already stored for this account: report it as a hit, not an error.
      // Unless the second upload asked for a different role — then the row is
      // NOT at deals/<role>/, and saying ok would bind a deal input to a path
      // that does not exist. decideDuplicate refuses that case.
      const prior = await sql<{ id: number; rel_path: string; bytes: number }>`
        SELECT id, rel_path, bytes FROM buzzy_assets
        WHERE user_id = ${user.id} AND sha256 = ${sha256} LIMIT 1
      `;
      const decision = decideDuplicate({
        requestedRole: isDealRole(rawRole) ? rawRole : null,
        requestedPath: storedRelPath,
        priorPath: prior[0]?.rel_path ?? storedRelPath,
      });
      if (!decision.ok) {
        setResponseStatus(event, 409);
        return {
          ok: false,
          duplicate: true,
          error: decision.message,
          code: decision.code,
          role: roleEcho,
          path: prior[0]?.rel_path ?? null,
        };
      }
      return {
        ok: true,
        duplicate: true,
        id: prior[0]?.id ?? null,
        path: decision.path,
        bytes: prior[0]?.bytes ?? body2.byteLength,
        sha256,
        role: decision.role,
      };
    }
    // Search words for the upload, from its name, its folder and any note the page
    // sent about it (x-bz-note: what the person said the file is).
    const note = Array.from(getHeader(event, "x-bz-note") || "", (ch) => (ch.charCodeAt(0) < 32 ? " " : ch)).join("").trim().slice(0, 600);
    // In Lockdown nothing leaves BeeZilla: the file's name and note are not sent to a model to be tagged (the 3D painter saves
    // a changed model here), and the words are written locally from them instead.
    void enrichLater(sql, user.id, inserted[0]!.id, {
      prompt: [note, storedRelPath.replace(/[/_-]+/g, " ")].filter(Boolean).join(" — "),
      filename,
      contentType,
    }, { local: await lockdownOn(sql, user.id) });
    return {
      ok: true,
      duplicate: false,
      id: inserted[0]!.id,
      path: inserted[0]!.rel_path,
      bytes: body2.byteLength,
      sha256,
      role: roleEcho,
      stripped,
    };
  }

  // ── GET /api/buzzy/assets — what this account already has ────────────
  if (method === "GET" && path === "/api/buzzy/assets") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    // Real videos still being made when the server last restarted are followed again, so they
    // reach this list (Library, Inspiration) without anyone waiting on a page.
    if (clipConfigured()) void resumeClipJobs(user.id).catch(() => undefined);
    const qs = new URLSearchParams(fullPath.split("?")[1] || "");
    const prefix = (qs.get("prefix") || "").slice(0, 200);
    const want = Math.min(Math.max(Number(qs.get("limit") || 200), 1), 1000);
    const offset = Math.max(Number(qs.get("offset") || 0), 0);
    // ?order=newest: the Library lists finished work newest first, and with a
    // limit the newest files must be the ones that come back. Path order stays
    // the default for the folder views that rely on it.
    const newest = qs.get("order") === "newest";
    // ?kind=audio: Inspiration's filters reach work older than the first page of everything.
    const kind = /^(?:photo|video|audio|3d|document)$/.test(qs.get("kind") ?? "") ? qs.get("kind")! : "";
    const sql = await getSql();
    const totals = await sql<{ files: string; total_bytes: string }>`
      SELECT COUNT(*)::text AS files, COALESCE(SUM(bytes), 0)::text AS total_bytes
      FROM buzzy_assets a WHERE user_id = ${user.id}
        AND (${prefix} = '' OR rel_path LIKE ${prefix + "%"})
        AND (${kind} = '' OR ${kind} = CASE WHEN a.content_type LIKE 'image/%' THEN 'photo' WHEN a.content_type LIKE 'video/%' THEN 'video'
          WHEN a.content_type LIKE 'audio/%' THEN 'audio' WHEN a.content_type LIKE 'model/%' OR a.filename ~* '\\.(glb|gltf|obj|usdz)$' THEN '3d' ELSE 'document' END)
    `;
    // The Library must name the work, not the file. A list of "music-2026-11-07-
    // 06-20-07.mp3" tells the owner nothing about which conversation produced it,
    // so join the job and carry its title alongside the row (same defect class as
    // the desktop issue where the column itself was missing). `title` is what to call a file whose
    // own name says nothing (fileNames.ts); `agent_id` is the bot whose conversation it came from.
    const rows = await sql<{
      id: number; filename: string; rel_path: string; content_type: string | null;
      bytes: number; created_at: string; job_id: string | null; session_id: string | null; job_title: string | null; agent_id: string | null;
      description: string | null; tags: string | null;
    }>`
      SELECT a.id, a.filename, a.rel_path, a.content_type, a.bytes, a.created_at,
             a.job_id, a.session_id, j.title AS job_title, s.agent_id,
             t.description, CASE WHEN a.content_type LIKE 'audio/%' THEN t.tags END AS tags
      FROM buzzy_assets a
      LEFT JOIN buzzy_asset_tags t ON t.asset_id = a.id
      LEFT JOIN buzzy_jobs j ON j.id = a.job_id
      LEFT JOIN buzzy_sessions s ON s.id = a.session_id AND s.user_id = a.user_id
      WHERE a.user_id = ${user.id}
        AND (${prefix} = '' OR a.rel_path LIKE ${prefix + "%"})
        AND (${kind} = '' OR ${kind} = CASE WHEN a.content_type LIKE 'image/%' THEN 'photo' WHEN a.content_type LIKE 'video/%' THEN 'video'
          WHEN a.content_type LIKE 'audio/%' THEN 'audio' WHEN a.content_type LIKE 'model/%' OR a.filename ~* '\\.(glb|gltf|obj|usdz)$' THEN '3d' ELSE 'document' END)
      ORDER BY (CASE WHEN ${newest}::boolean THEN a.created_at END) DESC NULLS LAST,
               (CASE WHEN ${newest}::boolean THEN a.id END) DESC NULLS LAST,
               a.rel_path ASC
      LIMIT ${want} OFFSET ${offset}
    `;
    return {
      ok: true,
      files: Number(totals[0]?.files ?? 0),
      totalBytes: Number(totals[0]?.total_bytes ?? 0),
      limit: want,
      offset,
      items: rows.map(({ description, tags, ...row }) => ({ ...row, title: fileTitleOf(row.filename, { description, tags }) || null })),
    };
  }

  // ── GET /api/buzzy/assets/:id — one stored file back ─────────────────
  if (method === "GET" && /^\/api\/buzzy\/assets\/\d+$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const id = Number(path.split("/").pop());
    const sql = await getSql();
    const rows = await sql<{
      filename: string; content_type: string | null; body: Buffer;
    }>`
      SELECT filename, content_type, body FROM buzzy_assets
      WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { ok: false, error: "No such file on this account.", code: "not_found" };
    }
    const row = rows[0]!;
    const policy = assetResponsePolicy(row.content_type || "application/octet-stream");
    setResponseHeader(event, "content-type", row.content_type || "application/octet-stream");
    setResponseHeader(event, "x-content-type-options", "nosniff");
    if (policy.sandbox) setResponseHeader(event, "content-security-policy", "sandbox");
    // A name with letters beyond plain ASCII (a song called “Don’t Stop”) can't go in a header as it
    // is: an ASCII stand-in, and the real name encoded (RFC 6266).
    const asciiName = row.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
    setResponseHeader(event, "content-disposition", `${policy.disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
    // A video or a song is played in parts: Safari asks for byte ranges and won't play
    // a video that can't be sent that way, and every browser needs it to jump ahead.
    const range = mediaRange(row.content_type, getHeader(event, "range"), row.body.byteLength);
    if (range.media) setResponseHeader(event, "accept-ranges", "bytes");
    if (range.unsatisfiable) {
      setResponseStatus(event, 416);
      setResponseHeader(event, "content-range", `bytes */${row.body.byteLength}`);
      return new Uint8Array(0);
    }
    if (range.part) {
      setResponseStatus(event, 206);
      setResponseHeader(event, "content-range", `bytes ${range.part.start}-${range.part.end}/${row.body.byteLength}`);
      return new Uint8Array(row.body.subarray(range.part.start, range.part.end + 1));
    }
    return new Uint8Array(row.body);
  }

  // ── DELETE /api/buzzy/assets/:id — remove one stored file from this account ──
  // Bytes are content-addressed per (user_id, sha256) (0048), so a delete can only
  // ever reach the caller's own row: another account's id is indistinguishable
  // from a missing one and must stay that way (404, no 403, no hint it exists).
  // What a delete must not do is leave a surface holding a broken pointer: the
  // tags row cascades (0060 FK), graph thumbnails are nulled here so a board
  // renders its default instead of an <img> that 404s. Music-edit history keeps
  // its rows — the instruction still happened; only the version link goes.
  if (method === "DELETE" && /^\/api\/buzzy\/assets\/\d+$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const id = Number(path.split("/").pop());
    if (!Number.isSafeInteger(id) || id <= 0) {
      setResponseStatus(event, 404);
      return { ok: false, error: "No such file on this account.", code: "not_found" };
    }
    const sql = await getSql();
    // Count the tags before the row goes: the FK cascade removes them with it, and
    // afterwards there is nothing left to count.
    const tagRows = await sql<{ tags: string }>`
      SELECT COUNT(*)::text AS tags FROM buzzy_asset_tags
      WHERE asset_id = ${id} AND user_id = ${user.id}
    `;
    const removed = await sql<{ id: number; filename: string; bytes: number }>`
      DELETE FROM buzzy_assets WHERE id = ${id} AND user_id = ${user.id}
      RETURNING id, filename, bytes
    `;
    if (!removed.length) {
      setResponseStatus(event, 404);
      return { ok: false, error: "No such file on this account.", code: "not_found" };
    }
    const row = removed[0]!;
    // thumb_asset_id is TEXT (0063) while the asset id is BIGINT: compare as text.
    const graphThumbs = await sql`
      UPDATE buzzy_graphs SET thumb_asset_id = NULL
      WHERE user_id = ${user.id} AND thumb_asset_id = ${String(id)}
      RETURNING 1
    `;
    const revisionThumbs = await sql`
      UPDATE buzzy_graph_revisions SET thumb_asset_id = NULL
      WHERE user_id = ${user.id} AND thumb_asset_id = ${String(id)}
      RETURNING 1
    `;
    return {
      ok: true,
      id: row.id,
      filename: row.filename,
      bytes: row.bytes,
      deleted: {
        asset: 1,
        tags: Number(tagRows[0]?.tags ?? 0),
        thumbnails: graphThumbs.length + revisionThumbs.length,
      },
      note: "The file is gone. Cards and links that pointed at it will no longer open it. This does not reach encrypted backups, which age out on their own schedule.",
    };
  }

  // ── GET /api/buzzy/pricing — what a model costs and who is on the frontier ──
  if (method === "GET" && path === "/api/buzzy/pricing") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const reachable = new Set(getModels().map((m) => m.model));
    const all = await priceTable();
    return {
      ok: true,
      reachable: all.filter((p) => reachable.has(p.model)),
      frontier: (await frontierModels()).filter((m) => reachable.has(m)),
      frontierTotal: (await frontierModels()).length,
    };
  }

  // ── POST /api/buzzy/frontier/rebuild — derive the ranking, do not hand-write it ──
  if (method === "POST" && path === "/api/buzzy/frontier/rebuild") {
    const opsKey = getHeader(event, "x-bz-ops-key") || "";
    const expected = process.env.BZ_OPS_KEY || "";
    if (!expected || opsKey !== expected) {
      setResponseStatus(event, 403);
      return { ok: false, error: "Ops key required.", code: "forbidden" };
    }
    const reachable = getModels().map((m) => m.model);
    const built = await buildRanking(reachable);
    await saveSnapshot(built as unknown as Parameters<typeof saveSnapshot>[0], built.source, built.note);
    return {
      ok: true,
      saved: await frontierAsOfLive(),
      reachable: reachable.length,
      frontierFlagged: built.all.filter((e) => e.onFrontier).map((e) => e.model),
      order: Object.fromEntries(Object.entries(built.categories).map(([k, v]) => [k, v.map((e) => e.model)])),
    };
  }

  // ── POST /api/buzzy/frontier — refresh the cached ranking ─────────────
  // Out-of-band only: a run must never wait on a third-party page. Guarded by
  // the ops key so a user cannot silently re-point every graph's model choice.
  if (method === "POST" && path === "/api/buzzy/frontier") {
    const opsKey = getHeader(event, "x-bz-ops-key") || "";
    const expected = process.env.BZ_OPS_KEY || "";
    if (!expected || opsKey !== expected) {
      setResponseStatus(event, 403);
      return { ok: false, error: "Ops key required.", code: "forbidden" };
    }
    let body: unknown;
    try {
      body = await event.req.json();
    } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "Send JSON.", code: "bad_json" };
    }
    const checked = validateSnapshot(body);
    if (!checked.ok) {
      setResponseStatus(event, 400);
      return { ok: false, error: checked.error, code: "bad_ranking" };
    }
    await saveSnapshot(checked.snap, checked.snap.source, checked.snap.note);
    return { ok: true, saved: await frontierAsOfLive() };
  }

  // ── GET /api/buzzy/frontier — what a pin resolves to, before it runs ──
  // The whiteboard uses this to show the model a node will use, and a run uses
  // the same function so what you see authored is what executes.
  if (method === "GET" && path === "/api/buzzy/frontier") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const qs = new URLSearchParams(fullPath.split("?")[1] || "");
    // The catalog is what this deployment can actually call; resolving against it
    // is what makes "unavailable" detectable instead of hypothetical.
    let catalog: string[] = [];
    try {
      catalog = getModels().map((m) => m.model);
    } catch {
      catalog = []; // unknown: resolvePin trusts the cache and marks it
    }
    const category = qs.get("category");
    const family = qs.get("family");
    const review = qs.get("review");
    try {
      if (review && category) {
        const r = await resolveReviewLive(review, category, Number(qs.get("position") || 1), catalog);
        return { ok: true, resolution: r, independent: r.provider !== providerOf(review) };
      }
      let pin: ModelPin;
      if (category) pin = { mode: "frontier", category, position: Number(qs.get("position") || 1) };
      else if (family) pin = { mode: "latest", family };
      else return { ok: true, frontier: await frontierAsOfLive(), catalog: catalog.length, reachable: catalog };
      const r = await resolvePinLive(pin, catalog, qs.get("avoid") || undefined);
      return { ok: true, resolution: r };
    } catch (e) {
      setResponseStatus(event, 400);
      return { ok: false, error: (e as Error).message, code: "unresolvable" };
    }
  }

  // ── /api/buzzy/runs — execute a graph, resume past a gate, read it back ──
  // Running is synchronous: a four-node workflow is a handful of model calls,
  // and a run that returns only after it finished cannot lie about its status.
  if (path.startsWith("/api/buzzy/runs")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const parts = path.split("/").filter(Boolean); // [api, buzzy, runs, id?, approve?]
    const runId = parts[3] || "";
    const action = parts[4] || "";

    if (method === "GET" && runId) {
      const run = await readRun(user.id, runId);
      if (!run) {
        setResponseStatus(event, 404);
        return { ok: false, error: "No such run on this account.", code: "not_found" };
      }
      return { ok: true, run };
    }

    if (method === "POST" && runId && action === "approve") {
      try {
        const r = await resumeRun(user.id, runId);
        const run = await readRun(user.id, runId);
        return { ok: true, resumed: r, run };
      } catch (e) {
        setResponseStatus(event, 400);
        return { ok: false, error: (e as Error).message, code: "cannot_resume" };
      }
    }
    setResponseStatus(event, 404);
    return { ok: false, error: "Use GET /api/buzzy/runs/:id or POST /api/buzzy/runs/:id/approve.", code: "not_found" };
  }

  // ── POST /api/buzzy/graphs/:id/run — start it ────────────────────────
  if (method === "POST" && /^\/api\/buzzy\/graphs\/[A-Za-z0-9_-]+\/run$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const graphId = path.split("/")[4]!;
    try {
      const r = await startRun(user.id, graphId);
      const run = await readRun(user.id, r.runId);
      return { ok: true, ...r, run };
    } catch (e) {
      setResponseStatus(event, 400);
      return { ok: false, error: (e as Error).message, code: "cannot_run" };
    }
  }

  // ── /api/buzzy/graphs/:id/revisions — the history the counter never kept ──
  if (method === "GET" && /^\/api\/buzzy\/graphs\/[A-Za-z0-9_-]+\/revisions(\/[0-9]+)?$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    // Parsed by helper, not by index: the index version tested the literal
    // "revisions" segment and made the list branch unreachable (400 on every call).
    const route = parseGraphDetailPath(path)!;
    const graphId = route.graphId;
    if (route.bad) {
      setResponseStatus(event, 400);
      return { ok: false, error: "Bad revision.", code: "bad_revision" };
    }
    if (route.revision !== null) {
      const found = await loadGraphRevision(user.id, graphId, route.revision);
      if (!found) {
        setResponseStatus(event, 404);
        return { ok: false, error: "No such revision on this account.", code: "not_found" };
      }
      return { ok: true, ...found };
    }
    return { ok: true, revisions: await listGraphRevisions(user.id, graphId) };
  }

  // ── /api/buzzy/graphs — author, list and read orchestration graphs ────
  // 6d's whiteboard writes through here; a run (6e) freezes what it reads.
  if (path === "/api/buzzy/graphs" || /^\/api\/buzzy\/graphs\/[A-Za-z0-9_-]+$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const graphId = path.startsWith("/api/buzzy/graphs/") ? path.split("/").pop()! : null;

    if (method === "GET" && graphId) {
      const g = await loadGraph(user.id, graphId);
      if (!g) {
        setResponseStatus(event, 404);
        return { ok: false, error: "No such graph on this account.", code: "not_found" };
      }
      return { ok: true, graph: g };
    }

    if (method === "GET") {
      const qs = new URLSearchParams(fullPath.split("?")[1] || "");
      const graphs = await listGraphs(user.id, Number(qs.get("limit") || 50));
      return { ok: true, graphs };
    }

    if (method === "POST") {
      let body: unknown;
      try {
        body = await event.req.json();
      } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON.", code: "bad_json" };
      }
      const b = body as Record<string, unknown>;
      // CR-3: the orchestration editor posts one `spec`. It is validated here with
      // the same function the page runs, and saved with its revision in one statement.
      if (b && typeof b === "object" && b.spec && typeof b.spec === "object") {
        try {
          const saved = await saveOrchestrationGraph(user.id, b.spec);
          return { ok: true, id: saved.id, version: saved.version, spec: saved.spec,
                   armed: saved.arm?.armed ?? 0, arm_reason: saved.arm?.reason ?? null };
        } catch (e) {
          setResponseStatus(event, 400);
          const err = e as Error & { code?: string; issues?: unknown };
          return { ok: false, error: err.message, code: err.code || "invalid_spec", issues: err.issues ?? [] };
        }
      }
      const checked = validateGraph(body);
      if (!checked.ok) {
        setResponseStatus(event, 400);
        return { ok: false, error: checked.error, code: checked.code };
      }
      const saved = await saveGraph(user.id, checked.graph);
      return { ok: true, id: saved.id, version: saved.version };
    }

    if (method === "DELETE") {
      // A graph a person created is theirs to remove. Before this branch the
      // request fell through to the 405 below, so the only copy of a scratch
      // workflow could never be deleted.
      if (!graphId) {
        setResponseStatus(event, 400);
        return { ok: false, error: "Name the graph to delete: DELETE /api/buzzy/graphs/:id", code: "graph_id_required" };
      }
      const r = await deleteGraph(user.id, graphId);
      if (!r.ok && r.code === "not_found") {
        setResponseStatus(event, 404);
        return { ok: false, error: "No such graph on this account.", code: "not_found" };
      }
      if (!r.ok) {
        setResponseStatus(event, 409);
        return {
          ok: false,
          error: `This graph has a run that is still ${r.status === "awaiting_approval" ? "waiting for approval" : r.status === "running" ? "running" : "queued"} — finish or cancel it first.`,
          code: "active_run",
          status: r.status,
        };
      }
      return { ok: true, deleted: graphId, runsDeleted: r.runs };
    }

    setResponseStatus(event, 405);
    return { ok: false, error: "Use GET, POST or DELETE.", code: "method_not_allowed" };
  }

  // ── POST /api/buzzy/chat/hush — they talked over this reply (liveVoice.ts) ──
  if (method === "POST" && path === "/api/buzzy/chat/hush") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const body = (await event.req.json().catch(() => null)) as { attemptId?: unknown } | null;
    const attempt = typeof body?.attemptId === "string" ? body.attemptId.trim().slice(0, 80) : "";
    return { ok: true, stopped: !!attempt && hush(user.id, attempt) };
  }

  // ── POST /api/buzzy/chat — session-gated ─────────────────────────────
  if (method === "POST" && path === "/api/buzzy/chat") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const userId = user.id;
    // CR-65 (#743): the person's socket, watched for the whole turn — the signal
    // stops the model calls and the tools when they leave the page mid-answer.
    const signal = requestSignal(event);

    let body: Record<string, unknown> = {};
    try {
      body = await readChatBody(event.req);
    } catch (err) {
      if (err instanceof ChatBodyTooLarge) {
        setResponseStatus(event, 413);
        return { ok: false, error: "This message is too large. Please shorten it and try again.", code: "message_too_large" };
      }
      /* empty body → bad_request from chatLoop */
    }

    const jobId: string | null = typeof body.jobId === "string" ? body.jobId : null;
    const sessionId: string | null = typeof body.sessionId === "string" ? body.sessionId : null;
    const message: string = typeof body.message === "string" ? body.message : "";
    const model: string | undefined = typeof body.model === "string" ? body.model : undefined;
    // The browser's own IANA timezone. Only used to date a created job's first run
    // on the owner's calendar; validated in scheduleJob.ts, UTC when absent.
    const timeZone = normalizeTimeZone(typeof body.timeZone === "string" ? body.timeZone : null);
    const attemptId: string | null = typeof body.attemptId === "string" && body.attemptId.trim()
      ? body.attemptId.trim().slice(0, 80)
      : null;
    const jobContext = typeof body.jobContext === "object" && body.jobContext !== null ? body.jobContext as Record<string, unknown> : undefined;
    // The composer's "Do it now": an instruction the person pressed, so it does
    // not depend on the model reading intent out of phrasing.
    const execute = body.execute === true;
    // A sub-board's own job, sent by the page (public/buzzy/sub-boards.js).
    const passedDown = body.passedDown === true;
    // The button pressed under BeeZilla's last reply (oneMode.ts): a few questions,
    // just go, the suggested answer, or a tapped budget amount. There is one mode, so an
    // old page's `mode: "work"` means nothing any more and is ignored.
    const choice: "ask" | "go" | "accept" | "amount" | null =
      body.choice === "ask" || body.choice === "go" || body.choice === "accept" || body.choice === "amount" ? body.choice : null;
    // Yes / Not now under "Push this to the cloud?" in the BeeZilla app (cloudSync.ts): the
    // person's press, the only thing that lets a conversation push anything to the cloud.
    const cloudChoice: string | null =
      typeof body.choice === "string" && /^cloud-push(?::off_[a-f0-9]{24}|-no)$/.test(body.choice) ? body.choice : null;
    // The person's own process from the whiteboard (edited agent.md, skills, output,
    // or a recipe they ran). Their instructions; chatLoop caps and appends them.
    const boardInstructions = typeof body.boardInstructions === "string"
      ? body.boardInstructions.slice(0, 8200)    // the summary (up to 7,800) and its pictures line
      : null;
    // The browser nodes (globes) on the board, with what BeeZilla needs to run one (browserRun.ts
    // cleans them): at most six.
    const browserNodes = Array.isArray(body.boardNodes) ? (body.boardNodes as unknown[]).slice(0, 6) : undefined;
    // What the owner is looking at on the Idea Board as this turn started (whiteboard.js
    // viewOf): read for this turn only, never stored with the conversation (boardView.ts).
    const boardView = cleanBoardView(body.boardView);
    // Pictures they added to the conversation since their last message (Talk's paper
    // clip or a drop on the chat): their own Library ids; BeeZilla looks at them.
    const pictureIds = Array.isArray(body.pictureIds)
      ? (body.pictureIds as unknown[])
          .map((v) => (typeof v === "number" ? v : typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : NaN))
          .filter((n) => Number.isSafeInteger(n) && n > 0)
          .slice(0, 4)
      : [];
    // Every picture on the board (whiteboard.js picturesOfCards): ids of their own Library files
    // (only ever read with their own user id), the card's name, the card and where it sits.
    const boardPictures = (Array.isArray(body.boardPictures) ? (body.boardPictures as unknown[]) : [])
      .slice(0, 160)
      .map((v) => {
        const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
        const id = Number(o.file);
        if (!Number.isSafeInteger(id) || id <= 0) return null;
        const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(Math.max(-1e6, Math.min(1e6, n))) : undefined);
        return {
          id,
          title: typeof o.title === "string" ? o.title.replace(/\s+/g, " ").trim().slice(0, 140) : "",
          card: typeof o.card === "string" && /^[A-Za-z0-9_:-]{1,64}$/.test(o.card) ? o.card : undefined,
          x: num(o.x),
          y: num(o.y),
        };
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);
    // Pictures added earlier in this conversation (Talk keeps them with the conversation).
    const chatPictureIds = Array.isArray(body.chatPictureIds)
      ? (body.chatPictureIds as unknown[]).map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 6)
      : [];
    // The expert they came from on the Experts page (a known id only).
    const expert = typeof body.expert === "string" && /^[a-z0-9]{2,20}$/.test(body.expert) ? body.expert : null;
    // The Talk bar's privacy control. Unknown values mean the default (no change).
    let privacy: "advocate" | "lockdown" | "open" | undefined =
      body.privacy === "lockdown" || body.privacy === "advocate" || body.privacy === "open" ? body.privacy : undefined;
    // Voice lane: stream text + audio back over SSE so speech starts on the
    // first audio chunk instead of after the whole buffered reply.
    const voice = body.voice === true;
    const voiceName = typeof body.voiceName === "string" ? body.voiceName.trim().slice(0, 24) : undefined;
    const surface: "text" | "voice" = voice ? "voice" : "text";
    const liveBody = voice && typeof body.live === "object" && body.live !== null ? (body.live as { heard?: unknown }) : null;
    const live = liveBody ? { heard: typeof liveBody.heard === "string" ? liveBody.heard.slice(0, 4000) : undefined } : null;

    const sql = await getSql();

    // Who answers: the conversation decides. A session that belongs to one of the person's
    // Zilla agents is spoken by that agent (agents.ts: its name, its job, in the prompt);
    // any other conversation is BeeZilla's own. Never a field of the request: a page that
    // says "agent: x" cannot make a conversation speak as an agent it does not belong to.
    let agent: AgentTurn | null = null;
    if (sessionId) {
      try { agent = await agentForSession(sql, userId, sessionId); } catch { agent = null; }
    }

    // The account's privacy mode wins when it is Lockdown: a second device, or a
    // page whose slider was never touched, must not run outside calls the owner
    // turned off. (Table from migration 0057; absent on an older database.)
    try {
      const pm = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
      const accountMode = pm[0]?.mode;
      if (accountMode === "lockdown") privacy = "lockdown";
      else if (!privacy && (accountMode === "advocate" || accountMode === "open")) privacy = accountMode;
    } catch { /* no table yet: the request's own value stands */ }

    // ── BZ-F024: pause/cancel stops future work (QA-15) ───────────────
    // A cancelled or paused job takes no new turns — no further model calls
    // happen against it until the owner deliberately resumes. Plain-language
    // consequences, never a silent no-op.
    if (jobId) {
      const access = await jobAccess(sql, jobId, userId);
      if (access === "foreign") {
        setResponseStatus(event, 404);
        return { error: "Job not found", code: "not_found" };
      }
      const st = access === "own" ? await sql<{ status: string | null }>`
        SELECT status FROM buzzy_jobs WHERE id = ${jobId} AND user_id = ${userId} LIMIT 1
      ` : [];
      const status = st[0]?.status ?? null;
      if (status === "Cancelled") {
        setResponseStatus(event, 409);
        return {
          ok: false,
          error: "This job is cancelled — nothing more will run on it. Start a new job if you want to pick the idea up again.",
          code: "job_cancelled",
        };
      }
      if (status === "Paused") {
        setResponseStatus(event, 409);
        return {
          ok: false,
          error: "This job is paused — no work (and no spend) is happening. Resume it when you're ready and we'll pick up where we stopped.",
          code: "job_paused",
        };
      }
    }

    // ── BZ-F024: attempt reconciliation (QA-09/10) ─────────────────────
    // A retried send with the same attemptId returns the STORED reply —
    // reconcile before reserving allowance: no new work means no new charge,
    // and a completed reply remains recoverable even at the daily limit.
    if (attemptId) {
      const prior = await sql<{ content: string }>`
        SELECT content FROM buzzy_chat_messages
        WHERE user_id = ${userId}
          AND COALESCE(job_id, '') = COALESCE(${jobId}, '')
          AND COALESCE(session_id, '') = COALESCE(${sessionId}, '')
          AND attempt_id = ${attemptId}
          AND role = 'assistant'
        ORDER BY created_at ASC LIMIT 1
      `;
      if (prior.length) {
        // Return the current brief so a retry after a reload still fills the box.
        const slotRows = await sql<{ key: string; value: string }>`
          SELECT key, value FROM buzzy_user_memory
          WHERE user_id = ${userId} AND job_id IS NOT DISTINCT FROM ${jobId || sessionId}
        `;
        const known = new Set([...STATEMENT_IDS, ...DEEPENING_IDS]);
        const slots: Record<string, string> = {};
        for (const r of slotRows) {
          if (known.has(r.key) && r.value?.trim()) slots[r.key] = r.value;
        }
        return { ok: true, reply: prior[0].content, reconciled: true, slots };
      }
    }

    // ── Plan + quota, before any provider call ───────────────────────────────
    // The web app calls the provider from OUR server, not through /api/inference,
    // so a session turn is metered and refused here. Without this a free account
    // could spend our quota from the web while the gateway refused the same account.
    // A display label is not a model id, so the allowlist applies to ids only.
    const modelId = model && model.includes("/") ? model : undefined;
    const quota = await reserveInference({ userId, model: modelId });
    if (!quota.ok) {
      await recordUsage({
        userId,
        scope: "inference",
        units: 0,
        ms: 0,
        status: "refused",
        code: quota.code ?? "quota",
        model: modelId ?? null,
      });
      setResponseStatus(event, quota.code === "model_not_allowed" ? 403 : quota.code === "plan_required" ? 402 : 429);
      return { ok: false, error: quota.error, code: quota.code, plan: quota.plan, limit: quota.limit, used: quota.used };
    }
    // The reservation already charged this turn, before any provider call.

    let companyId: string | null = null;
    if (typeof body.companyId === "string" && isCompanyId(body.companyId)) {
      companyId = body.companyId;
    } else if (sessionId) {
      const sess = await sql<{ company_id: string | null }>`
        SELECT company_id FROM buzzy_sessions
        WHERE id = ${sessionId} AND user_id = ${userId}
        LIMIT 1
      `;
      const fromSession = sess[0]?.company_id;
      if (typeof fromSession === "string" && isCompanyId(fromSession)) companyId = fromSession;
    }
    const company = companyId ? await confirmedCompanyContext(sql, userId, companyId) : null;
    // Customer memory (component #2): inject approved-work history so later
    // jobs don't re-ask what earlier approvals already established.
    let customerMemoryBlock = "";
    if (companyId) {
      try {
        const memRows = await sql`
          SELECT customer_memory FROM buzzy_companies
          WHERE id = ${companyId} AND user_id = ${userId} AND customer_memory != '[]'::jsonb
          LIMIT 1
        `;
        const mem = memRows[0]?.customer_memory as CustomerMemoryEntry[] | undefined;
        if (Array.isArray(mem) && mem.length > 0) customerMemoryBlock = memoryContextBlock(mem);
      } catch { /* memory is additive — never block the chat */ }
    }

    // The brain (brain.ts): which folder this turn is about, and who is speaking, so an agent's
    // panel can show the folders it often works in and a folder its recent conversations.
    // One small write; it never throws, and a message about nothing in particular writes nothing.
    await noteTurn(sql, userId, { agentId: agent?.id ?? null, sessionId, message });

    const turnStarted = Date.now();
    await recordTelemetry(sql, { userId, jobId, event: "run_started", props: { surface } });

    const turnStages: Array<{ phase: string; label: string; etaMs?: number; atMs: number }> = [];
    const turnTools: Array<{ name: string; state: string; ms?: number }> = [];
    // Their own AI key, when they saved one: every completion in this turn goes to
    // their provider instead of the deployment's (owner, 2026-11-18).
    const ownKey = await overrideFor(sql, userId);
    // BZ015: a reply stream that dies stops the turn, as a closed socket does.
    const cancelTurn = () => personLeft(event);
    const runTurn = (opts?: {
      speech?: VoiceHandlers;
      onText?: (t: string) => void;
      onTool?: (e: { name: string; state: "running" | "done" | "failed"; ms?: number }) => void;
      onStage?: (s: { phase: string; label: string; etaMs?: number }) => void;
      onFlow?: (f: FlowStep) => void;
      onTalk?: (e: TalkEvent) => void;
      /** The "How it works" box: each step the turn takes and each model call (boardTrace.ts). */
      onTrace?: TraceSink;
      /** Words for the page to put on the beat (beatVoice.ts). */
      onBeat?: (e: BeatEvent) => void;
    }) =>
      withLlmOverride(ownKey, () => withBoardTrace(opts?.onTrace, { message, surface }, async () => {
        const done = await chatLoop({
        userId,
        jobId,
        sessionId,
        message,
        model,
        attemptId,
        timeZone,
        jobContext,
        execute,
        choice,
        cloudChoice,
        passedDown,
        privacy,
        companyName: company?.name ?? null,
        companyFacts: company?.facts ?? [],
        customerMemoryBlock,
        agent,
        surface,
        speech: opts?.speech,
        live,
        beatNow: readBeatNow(body.beat),
        onBeat: opts?.onBeat,
        voiceName,
        onText: opts?.onText,
        // Drop this and the SSE sink above is dead code: the loop fires, nothing
        // reaches the client, and the voice lane stays silent mid-tool.
        // The same events are recorded, so a turn leaves a log behind it and not
        // only a stream of events the page throws away.
        onTool: (e) => { turnTools.push(e); traceTool(e); opts?.onTool?.(e); },
        onStage: (st) => { turnStages.push({ ...st, atMs: Date.now() - turnStarted }); opts?.onStage?.(st); },
        // The board's live steps are steps in the "How it works" box too (boardTrace.ts traceFlow).
        onFlow: (f) => { traceFlow(f); opts?.onFlow?.(f); },
        // talk {state,thread,from,to,question,answer?}: one bot asking another, so the page shows
        // both faces in the conversation while it happens (agentTalk.ts).
        onTalk: opts?.onTalk,
        boardInstructions,
        boardView,
        pictureIds,
        browserNodes,
        chatPictureIds,
        boardPictures,
        expert,
        // CR-65 (#743): the request's own signal — the turn stops if they leave.
        signal,
        });
        // The last line in the box: the answer going back to the Chat card.
        const said = typeof done.reply === "string" ? done.reply.trim().length : 0;
        traceOutput(done.ok === false && !said
          ? `Nothing to send: ${String(done.error || "the turn could not answer").slice(0, 160)}`
          : `${said.toLocaleString("en-US")} chars back to the Chat card${done.artifacts && done.artifacts.length ? ` · ${done.artifacts.length} file${done.artifacts.length === 1 ? "" : "s"}` : ""}`);
        return done;
      })).then(async (result) => {
        try {
          await sql`
            INSERT INTO buzzy_turn_log (user_id, session_id, job_id, surface, model, latency_ms, stages, tools, artifacts)
            VALUES (${userId}, ${sessionId}, ${(result as { jobId?: string }).jobId ?? jobId ?? null},
                    ${surface}, ${(result as { model?: string }).model ?? null},
                    ${(result as { timings?: { totalMs?: number } }).timings?.totalMs ?? null},
                    ${JSON.stringify(turnStages)}::jsonb, ${JSON.stringify(turnTools)}::jsonb,
                    ${JSON.stringify((result as { artifacts?: unknown[] }).artifacts ?? [])}::jsonb)
          `;
        } catch (err) {
          console.warn("[buzzy/turn-log] insert failed:", err instanceof Error ? err.message : err);
        }
        // In the BeeZilla app on a computer, the folder of files follows (localFolder.ts): this chat
        // and anything it made are written there a little later, off the turn's path.
        mirrorSoon(sql, userId);
        return result;
      });

    // ── Voice lane: text + audio streamed as Server-Sent Events ────────
    // Events: text {t} · audio {b64,format} · beat {BeatEvent} · done {ChatResponse} · error {error}
    // The final `done` payload is the SAME ChatResponse the text lane returns,
    // so the client runs one post-processing path for both.
    if (voice) {
      const encoder = new TextEncoder();
      const readout = new AbortController();
      const spoken = speakingNow(userId, attemptId, readout);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          let audioSent = false;
          const send = (event: string, data: unknown) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
              if (event === "audio") audioSent = true;
            } catch {
              closed = true;
              readout.abort();
              cancelTurn();
            }
          };
          // A turn that waits on a long tool (BeeZilla's browser doing a job) still says something
          // every 15 s: a proxy on the way closes a connection that goes quiet.
          const beat = setInterval(() => {
            if (closed) return;
            try { controller.enqueue(encoder.encode(": ping\n\n")); } catch { closed = true; readout.abort(); cancelTurn(); }
          }, 15_000);
          const disconnected = () => { closed = true; clearInterval(beat); };
          signal.addEventListener("abort", disconnected, { once: true });
          if (signal.aborted) disconnected();
          try {
            const result = await runTurn({
              speech: {
                signal: readout.signal,
                onText: (t) => send("text", { t }),
                onAudio: (b64, format) => send("audio", { b64, format }),
              },
              // Events: tool {name,state,ms} — so a long tool is named while it runs.
              onTool: (e) => send("tool", e),
              // stage {phase,label,etaMs} — what the turn is doing, and how long it should take.
              onStage: (st) => send("stage", st),
              // flow {kind,id,title,parent,state,url} — the live whiteboard.
              onFlow: (f) => send("flow", f),
              // talk {state,thread,from,to,question,answer?} — one bot asking another, with both faces.
              onTalk: (t) => send("talk", t),
              // trace {turn,id,kind,label,detail,…} — the "How it works" box on the board (boardTrace.ts).
              onTrace: (e) => send("trace", e),
              // beat {parts,clips,beat,…} — words for the page to say in exact time (beatVoice.ts).
              onBeat: (set) => send("beat", set),
            });
            send("done", result);
            if (result.timings) {
              await recordVoiceMetrics(sql, {
                userId,
                jobId,
                sessionId,
                source: "server",
                // What one mode did this turn (go, offer, ask, ticket): how often
                // BeeZilla stops to ask is the friction it costs people.
                mode: result.oneMode?.step ?? null,
                model: result.timings.model,
                ttftMs: result.timings.ttftMs,
                ttfaMs: result.timings.ttfaMs,
                turnMs: result.timings.totalMs,
                extractMs: result.timings.extractMs,
                llmMs: result.timings.llmMs,
                honchoMs: result.timings.honchoMs,
                replyChars: result.reply?.length ?? 0,
                spoken: audioSent && !readout.signal.aborted && !result.voiceIncomplete,
              });
            }
          } catch (err) {
            if (signal.aborted) return;
            console.error("[buzzy/voice] turn failed:", err instanceof Error ? err.message : err);
            send("error", { error: "The voice turn failed. Try again — the text chat still works." });
          } finally {
            spoken();
            clearInterval(beat);
            signal.removeEventListener("abort", disconnected);
            closed = true;
            try {
              controller.close();
            } catch {
              /* already closed by the client */
            }
          }
        },
        cancel() { readout.abort(); cancelTurn(); },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // ── Typed lane, streamed ───────────────────────────────────────────
    // Same SSE contract as the voice lane minus audio: `text` deltas then
    // `done`. The page paints words as they arrive instead of after the whole
    // reply is buffered.
    if (body.stream === true) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          const send = (event: string, data: unknown) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            } catch {
              closed = true;
              cancelTurn();
            }
          };
          const beat = setInterval(() => {
            if (closed) return;
            try { controller.enqueue(encoder.encode(": ping\n\n")); } catch { cancelTurn(); }
          }, 15_000);
          const disconnected = () => { closed = true; clearInterval(beat); };
          signal.addEventListener("abort", disconnected, { once: true });
          if (signal.aborted) disconnected();
          try {
            const result = await runTurn({
              onText: (t) => send("text", { t }),
              onTool: (e) => send("tool", e),
              onStage: (st) => send("stage", st),
              onFlow: (f) => send("flow", f),
              onTalk: (t) => send("talk", t),
              onTrace: (e) => send("trace", e),
              onBeat: (set) => send("beat", set),
            });
            send("done", result);
          } catch (err) {
            if (signal.aborted) return;
            console.error("[buzzy/text] turn failed:", err instanceof Error ? err.message : err);
            send("error", { error: "The turn failed. Try again." });
          } finally {
            clearInterval(beat);
            signal.removeEventListener("abort", disconnected);
            closed = true;
            try { controller.close(); } catch { /* already closed */ }
          }
        },
        cancel() { cancelTurn(); },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    let result;
    try {
      result = await runTurn();
    } catch (err) {
      if (!signal.aborted) throw err;
      return new Response(null, { status: 499 });
    }
    // Typed turns belong in the same log. Until now only the voice lane wrote a
    // server sample, so a slow typed turn left no trace at all — which is
    // exactly the turn the owner asked to have reviewed.
    if (result.timings) {
      try {
        await recordVoiceMetrics(sql, {
          userId,
          jobId,
          sessionId,
          source: "server",
          mode: result.oneMode?.step ?? null,
          lane: "text",
          model: result.timings.model,
          ttftMs: result.timings.ttftMs,
          ttfaMs: result.timings.ttfaMs,
          turnMs: result.timings.totalMs,
          extractMs: result.timings.extractMs,
          llmMs: result.timings.llmMs,
          honchoMs: result.timings.honchoMs,
          replyChars: result.reply?.length ?? 0,
          spoken: false,
        });
      } catch { /* metrics never break a turn */ }
    }
    // BZ-F039: a draft was shown to the human (no content recorded — ids and
    // timing only). Check verdicts travel as their own events.
    const replyText = typeof (result as { reply?: unknown }).reply === "string" ? String((result as { reply: string }).reply) : "";
    await recordTelemetry(sql, { userId, jobId, event: "draft_shown",
      props: { surface: "chat", ms: Date.now() - turnStarted, count: replyText.length > 0 ? 1 : 0 } });
    return result;
  }

  // ── Voice + turn latency metrics ───────────────────────────────────
  // POST: client beacon (what the owner experienced). GET: the readout —
  // p50/p95 time-to-talk and turn time, per day, for the signed-in account.
  if (method === "POST" && path === "/api/buzzy/voice-metrics") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      /* empty body — record what we have */
    }
    const num = (key: string): number | null => {
      const v = body[key];
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      return Math.max(0, Math.min(600000, Math.round(v)));
    };
    const sql = await getSql();
    await recordVoiceMetrics(sql, {
      userId: user.id,
      jobId: typeof body.jobId === "string" ? body.jobId : null,
      sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
      source: "client",
      mode: typeof body.mode === "string" ? body.mode.slice(0, 16) : null,
      model: typeof body.model === "string" ? body.model.slice(0, 64) : null,
      asrMs: num("asrMs"),
      ttftMs: num("ttftMs"),
      ttfaMs: num("ttfaMs"),
      turnMs: num("turnMs"),
      replyChars: num("replyChars"),
      audioBytes: num("audioBytes"),
      spoken: body.spoken === true,
      lane: typeof body.lane === "string" ? body.lane.slice(0, 8) : null,
      speechMs: num("speechMs"),
      preRollMs: num("preRollMs"),
    });
    return { ok: true };
  }
  // ── GET /api/buzzy/entitlement — the plan this account is actually on ────────
  // A UI must be able to say "you are on X, Y left" without guessing, and support
  // must be able to answer the same question for one user.
  if (method === "GET" && path === "/api/buzzy/entitlement") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    return { ok: true, ...(await describeEntitlement(user.id)) };
  }

  // ── GET /api/buzzy/admin/feedback — what testers reported (admins) ───────────
  // ?id=<report> returns that report's screenshot; otherwise the newest 200.
  // id is TEXT in 0059, so it is passed straight through — no Number() anywhere,
  // or a non-numeric id would become NaN and silently read nothing.
  if (method === "GET" && path === "/api/buzzy/admin/feedback") {
    if (!(await adminAuthorized(event))) {
      setResponseStatus(event, 403);
      return { ok: false, error: "Only BeeZilla admins can read feedback.", code: "forbidden" };
    }
    const sql = await getSql();
    const one = queryValue(fullPath, "id");
    if (one) return { ok: true, id: one, screenshot: await feedbackScreenshot(sql, one) };
    return { ok: true, feedback: await listFeedback(sql) };
  }

  // ── GET /api/buzzy/admin/turns — CR-63: what happened in each turn ──────────
  // The trace of a turn, without reading a conversation by hand: which prompt version ran,
  // which models it called, tokens and cost, which tools were offered and which were called
  // (with the round), why the surface was open, which guards fired, how it finished, whether
  // the tool budget ran out, and the latency of each stage.
  //
  //   GET /api/buzzy/admin/turns                     the account's newest turns
  //   GET /api/buzzy/admin/turns?session=&day=&tool=&guard=&error=   filtered
  //   GET /api/buzzy/admin/turns/:turnId             one turn, with its tool calls
  //   GET /api/buzzy/admin/turns/summary?day=        one day's counts (CR-63 AC5 clause A)
  //
  // Access: owner or admin OF THE ACCOUNT (team.ts roles). A member or reviewer gets 403 —
  // a trace names the tools and errors of somebody else's run. Reading across accounts needs
  // the deployment's admin list (BZ_ADMIN_EMAILS) plus ?account=<id>, never a role on one
  // account. There is no message text in this table to leak: capturing it is CR-58's scope.
  //
  // "summary" is matched BEFORE the :turnId branch on purpose: it is seven characters of
  // [A-Za-z0-9:_-], so the one-turn regex would happily swallow it and answer 404 "no such
  // turn". test-turn-summary.ts pins that /summary returns the summary, not a turn lookup.
  const turnSummary = path === "/api/buzzy/admin/turns/summary";
  const turnOne = turnSummary
    ? null
    : path.match(/^\/api\/buzzy\/admin\/turns\/([A-Za-z0-9:_-]{3,80})$/);
  if (method === "GET" && (path === "/api/buzzy/admin/turns" || turnSummary || turnOne)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    // BZ016: a team's turns only when that team is the chosen account.
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const viewer: TurnsViewer = {
      accountId: acting.accountId,
      role: acting.role,
      platformAdmin: isAdminEmail((user as { email?: string | null }).email ?? null),
      email: user.email ?? null,
    };
    const limit = queryValue(fullPath, "limit");
    const answer = turnSummary
      ? await readTurnSummary(sql, viewer, {
          day: queryValue(fullPath, "day"),
          account: queryValue(fullPath, "account"),
        })
      : await readTurns(sql, viewer, {
          sessionId: queryValue(fullPath, "session"),
          day: queryValue(fullPath, "day"),
          tool: queryValue(fullPath, "tool"),
          guard: queryValue(fullPath, "guard"),
          error: queryValue(fullPath, "error"),
          account: queryValue(fullPath, "account"),
          limit: limit && /^\d+$/.test(limit) ? Number(limit) : null,
          turnId: turnOne ? turnOne[1]! : queryValue(fullPath, "turn"),
        });
    setResponseStatus(event, answer.status);
    return answer.body;
  }

  // ── POST /api/buzzy/admin/plan — put an account on a plan (ops or admin) ────
  // The billing hook writes here. Stripe (or a manual grant) maps to one call, so
  // entitlement logic has exactly one writer and cannot drift from the invoice.
  // An admin may grant by email: a tester is named by the address they signed up
  // with, not by an internal id nobody can see.
  if (method === "POST" && path === "/api/buzzy/admin/plan") {
    if (!(await adminAuthorized(event))) {
      setResponseStatus(event, 403);
      return { ok: false, error: "Ops key or admin account required.", code: "forbidden" };
    }
    const body = (await event.req.json().catch(() => ({}))) as {
      user?: string;
      userId?: string;
      email?: string;
      plan?: string;
      planUntil?: string;
      note?: string;
    };
    let userId = String(body.user ?? body.userId ?? "").trim();
    const plan = String(body.plan ?? "").trim().toLowerCase();
    if (!userId && body.email) {
      const found = await userIdForEmail(await getSql(), String(body.email));
      if (!found) {
        setResponseStatus(event, 404);
        return { ok: false, error: "No account has that email.", code: "no_account" };
      }
      userId = found;
    }
    if (!userId) {
      setResponseStatus(event, 400);
      return { ok: false, error: "which account? pass user=<id>", code: "no_user" };
    }
    if (plan !== "free" && plan !== "starter" && plan !== "pro") {
      setResponseStatus(event, 400);
      return { ok: false, error: "plan must be free, starter or pro", code: "bad_plan" };
    }
    const until = body.planUntil ? new Date(String(body.planUntil)) : null;
    if (until && Number.isNaN(until.getTime())) {
      setResponseStatus(event, 400);
      return { ok: false, error: "planUntil is not a date", code: "bad_date" };
    }
    await setPlan(userId, plan as PlanName, until, body.note);
    return { ok: true, ...(await describeEntitlement(userId)) };
  }

  // ── POST /api/buzzy/admin/revoke-tokens — every token minted so far is stale ─
  // Instant revocation without a deny list: the account's epoch moves, and the
  // gateway refuses any claim whose iat is older. Next sign-in mints past it.
  if (method === "POST" && path === "/api/buzzy/admin/revoke-tokens") {
    if (!opsAuthorized(event)) {
      setResponseStatus(event, 403);
      return { ok: false, error: "Ops key required.", code: "forbidden" };
    }
    const body = (await event.req.json().catch(() => ({}))) as { user?: string; userId?: string };
    const userId = String(body.user ?? body.userId ?? "").trim();
    if (!userId) {
      setResponseStatus(event, 400);
      return { ok: false, error: "which account? pass user=<id>", code: "no_user" };
    }
    const revokedAt = await revokeTokens(userId);
    return { ok: true, user: userId, revokedAt: revokedAt.toISOString() };
  }

  if (method === "GET" && path === "/api/buzzy/voice-metrics") {
    const ops = opsAuthorized(event);
    const user = ops ? null : await getSessionUserFromHeaders(headersFromEvent(event));
    if (!ops && !user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const opsUser = ops ? queryValue(fullPath, "user") : null;
    const sql = await getSql();
    // Never a nested query fragment (postgres.js would execute it). Two plain
    // parameters instead: "everything" for the operator, "one owner" otherwise.
    const scopeAll = ops && !opsUser;
    // `user` is null on the ops path, so it must be optional here.
    const scopeUid = opsUser ?? user?.id ?? "";
    const daysRaw = Number(queryValue(fullPath, "days"));
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(90, Math.round(daysRaw)) : 7;
    try {
    const summary = (await sql`
      SELECT
        count(*)::int                                              AS turns,
        count(*) FILTER (WHERE spoken)::int                        AS spoken_turns,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY ttfa_ms)       AS ttfa_p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY ttfa_ms)      AS ttfa_p95,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY ttft_ms)       AS ttft_p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms)      AS ttft_p95,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY turn_ms)       AS turn_p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY turn_ms)      AS turn_p95,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY llm_ms)        AS llm_p50,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract_ms)    AS extract_p50,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY asr_ms)        AS asr_p50
      FROM buzzy_voice_metrics
      WHERE (${scopeAll} OR user_id = ${scopeUid})
        AND created_at > now() - (${days} * interval '1 day')
    `) as Array<Record<string, number | null>>;
    const byDay = (await sql`
      SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
             count(*)::int                                        AS turns,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY ttfa_ms) AS ttfa_p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY ttfa_ms) AS ttfa_p95,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY turn_ms) AS turn_p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY turn_ms) AS turn_p95
      FROM buzzy_voice_metrics
      WHERE (${scopeAll} OR user_id = ${scopeUid})
        AND created_at > now() - (${days} * interval '1 day')
      GROUP BY 1 ORDER BY 1 DESC
    `) as Array<Record<string, unknown>>;
    const recent = (await sql`
      SELECT created_at, source, mode, model, lane, asr_ms, ttft_ms, ttfa_ms, turn_ms,
             extract_ms, llm_ms, reply_chars, spoken, session_id, user_id, speech_ms,
             pre_roll_ms
      FROM buzzy_voice_metrics
      WHERE (${scopeAll} OR user_id = ${scopeUid})
      ORDER BY created_at DESC LIMIT 25
    `) as Array<Record<string, unknown>>;
    // One row per TURN, not per sample: the server row and the client row are
    // written ~1ms apart for the same turn, and only together do they answer
    // "how long did the owner talk, and how long did we take to answer".
    // One entry per TURN. The server row and the client row for the same turn
    // are written ~1ms apart, so pair by session id and proximity — bucketing by
    // clock time splits them at bucket edges.
    const rowsSorted = (recent as Array<Record<string, any>>)
      .slice()
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    const used = new Set<number>();
    const shaped: Array<Record<string, unknown>> = [];
    for (let i = 0; i < rowsSorted.length; i++) {
      if (used.has(i)) continue;
      const r = rowsSorted[i];
      used.add(i);
      let partner: Record<string, any> | null = null;
      for (let j = i + 1; j < rowsSorted.length; j++) {
        if (used.has(j)) continue;
        const q = rowsSorted[j];
        if (q.session_id !== r.session_id || q.source === r.source) continue;
        if (Math.abs(new Date(r.created_at).getTime() - new Date(q.created_at).getTime()) > 3000) break;
        partner = q;
        used.add(j);
        break;
      }
      const c = (r.source === "client" ? r : partner) ?? {};
      const v = (r.source === "server" ? r : partner) ?? {};
      shaped.push({
        at: r.created_at,
        session_id: r.session_id,
        user_id: r.user_id,
        model: c.model ?? v.model ?? null,
        lane: c.lane ?? v.lane ?? null,
        speech_ms: c.speech_ms ?? v.speech_ms ?? null,
        pre_roll_ms: c.pre_roll_ms ?? null,
        asr_ms: c.asr_ms ?? null,
        ttft_ms: c.ttft_ms ?? v.ttft_ms ?? null,
        ttfa_ms: c.ttfa_ms ?? v.ttfa_ms ?? null,
        turn_ms: c.turn_ms ?? v.turn_ms ?? null,
        reply_chars: c.reply_chars ?? v.reply_chars ?? null,
        spoken: c.spoken ?? v.spoken ?? null,
        overhead_ms:
          c.turn_ms != null && v.turn_ms != null ? Math.round(c.turn_ms - v.turn_ms) : null,
      });
    }
    return { ok: true, days, summary: summary[0] ?? null, byDay, turns: shaped, recent };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[buzzy/ops] voice-metrics read failed:", msg);
      if (ops) { setResponseStatus(event, 500); return { ok: false, error: msg }; }
      throw err;
    }
  }

  // ── GET /api/buzzy/tool-calls — what the harness actually ran ───────
  // Read-back for the tool telemetry. Identity + timing only; no arguments or
  // result text, so this is safe to expose to the signed-in owner.
  if (method === "GET" && path === "/api/buzzy/tool-calls") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const daysRaw = Number(queryValue(fullPath, "days"));
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(90, Math.round(daysRaw)) : 1;
    const calls = (await sql`
      SELECT created_at, tool, gate, ms, ok, error_code, result_bytes, path, job_id
      FROM buzzy_tool_calls
      WHERE user_id = ${user.id}
        AND created_at > now() - (${days} * interval '1 day')
      ORDER BY created_at DESC
      LIMIT 50
    `) as Array<Record<string, unknown>>;
    const summary = (await sql`
      SELECT tool,
             count(*)::int                                        AS calls,
             count(*) FILTER (WHERE ok)::int                      AS ok_calls,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)      AS ms_p50,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)     AS ms_p95
      FROM buzzy_tool_calls
      WHERE user_id = ${user.id}
        AND created_at > now() - (${days} * interval '1 day')
      GROUP BY tool ORDER BY calls DESC
    `) as Array<Record<string, unknown>>;
    return { ok: true, days, summary, calls };
  }

  // ── GET /api/buzzy/jobs/:id/document — approval-gated artifact download ─
  // The .docx produced by render_document is downloadable ONLY after the
  // owner has approved the job (plan doc 23 Phase 1 acceptance).
  const pathParts = path.split("/"); // ["", "api", "buzzy", "jobs", ":id", "document"]
  if (method === "GET" && pathParts[2] === "buzzy" && pathParts[3] === "jobs" && pathParts[5] === "document") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const jobId = pathParts[4];
    const sql = await getSql();
    const rows = await sql`
      SELECT data->>'approved' AS approved, data->'artifact' AS artifact
      FROM buzzy_jobs WHERE id = ${jobId} AND user_id = ${user.id}
    `;
    const row = rows[0];
    if (!row || !row.artifact) {
      setResponseStatus(event, 404);
      return { error: "No document on this job", code: "not_found" };
    }
    if (row.approved !== "true") {
      setResponseStatus(event, 403);
      return { error: "Approve the document first, then download it.", code: "approval_required" };
    }
    const artifact = row.artifact as { filename?: string; bytesB64?: string; contentType?: string };
    if (!artifact.bytesB64) {
      setResponseStatus(event, 404);
      return { error: "No document on this job", code: "not_found" };
    }
    const bytes = Buffer.from(artifact.bytesB64, "base64");
    await recordTelemetry(sql, { userId: user.id, jobId, event: "exported",
      props: { format: artifact.contentType ?? "docx" } });
    setResponseStatus(event, 200);
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": artifact.contentType ?? "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${artifact.filename ?? "document.docx"}"`,
      },
    });
  }

  // ── Scheduled jobs (plan doc 23, component #5) ──────────────────────
  // Create/list/delete: owner-facing. Run: cron-friendly, secret-gated.
  if (method === "POST" && path === "/api/buzzy/scheduled") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const body = await event.req.json().then((b: any) => (b && typeof b === "object" ? b : {})).catch(() => ({}));
    // CR-38: the row is written by the same store function the Talk tool calls
    // (`createScheduledJob`), so the two paths cannot drift. The route keeps its
    // historical default for a cadence it does not recognise.
    const cadence = normalizeCadence(body.cadence) ?? "weekly";
    const companyId = typeof body.companyId === "string" && isCompanyId(body.companyId) ? body.companyId : null;
    // #636 follow-up: the route may pass the wall clock the person asked for, in
    // their own zone. Absent fields mean the old cadence-step behaviour, exactly
    // as before, so an older client keeps working.
    const anchor = {
      dayOfWeek: Number.isInteger(body.dayOfWeek) ? Number(body.dayOfWeek) : null,
      dayOfMonth: Number.isInteger(body.dayOfMonth) ? Number(body.dayOfMonth) : null,
      atMinute: Number.isInteger(body.atMinute) ? Number(body.atMinute) : null,
      timeZone: normalizeTimeZone(typeof body.timeZone === "string" ? body.timeZone : null),
    };
    const sql = await getSql();
    // The Scheduled tab (owner, 2026-12-08): a job may belong to one of the person's own Zilla
    // agents. Only an agent they own is kept; anything else (or none) is BeeZilla's.
    const wantAgent = scheduleAgentId(body.agentId);
    const agentId = wantAgent && (await ownsAgent(sql, user.id, wantAgent)) ? wantAgent : null;
    const created = await createScheduledJob(sql, user.id, {
      name: body.name,
      prompt: body.prompt,
      cadence,
      companyId,
      anchor,
      agentId,
    });
    if (!created.ok) {
      setResponseStatus(event, 400);
      return { error: created.error, code: created.code };
    }
    return { ok: true, scheduled: { id: created.job.id, name: created.job.name, cadence: created.job.cadence } };
  }
  if (method === "GET" && path === "/api/buzzy/scheduled") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await listScheduledJobs(sql, user.id);
    return { ok: true, scheduled: rows };
  }
  // ── PATCH /api/buzzy/scheduled/:id — turn one job on or off ─────────
  // CR-48 slice 1: the Planner's pause/resume switch. The same store function
  // the page calls; the row is found by id AND the signed-in person, so an id
  // belonging to another account changes nothing (404, never a cross-account
  // write). The body is exactly `{ enabled: boolean }` — no other column can be
  // changed through this route.
  if (method === "PATCH" && path.startsWith("/api/buzzy/scheduled/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const body = await event.req.json().then((b: any) => (b && typeof b === "object" ? b : {})).catch(() => ({}));
    if (typeof body.enabled !== "boolean") {
      setResponseStatus(event, 400);
      return { ok: false, code: "bad_request", error: "Say whether the job should be on: { enabled: true } or { enabled: false }." };
    }
    let jobId = "";
    try {
      jobId = decodeURIComponent(path.slice("/api/buzzy/scheduled/".length));
    } catch {
      jobId = path.slice("/api/buzzy/scheduled/".length);
    }
    const sql = await getSql();
    const changed = await setScheduledEnabled(sql, user.id, jobId, body.enabled);
    if (!changed.ok) {
      setResponseStatus(event, 404);
      return { ok: false, code: changed.code, error: changed.error };
    }
    return { ok: true, job: changed.job };
  }
  if (method === "DELETE" && path.startsWith("/api/buzzy/scheduled/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    // CR-38: the same removal the `schedule_job` tool performs. An id that is not
    // this account's is a no-op, exactly as before; `removed` says which it was.
    // CR-38c: the path segment is an ID and nothing else (`by: "id"`). It used to
    // reach the name matcher, so `DELETE /api/buzzy/scheduled/Monday` could remove
    // a job whose name merely contained "Monday" — a deletion with no confirmation,
    // driven by a URL anyone can type. A name is not an id; this route deletes by
    // id, and a body-less cancel by name goes through the tool (exact match only).
    let jobId = "";
    try {
      jobId = decodeURIComponent(path.slice("/api/buzzy/scheduled/".length));
    } catch {
      jobId = path.slice("/api/buzzy/scheduled/".length);
    }
    const cancelled = await cancelScheduledJob(sql, user.id, jobId, { by: "id" });
    return {
      ok: true,
      removed: cancelled.ok ? 1 : 0,
      ...(cancelled.ok ? { remaining: cancelled.remaining } : { code: cancelled.code }),
    };
  }
  // Cron runner: each due run lands a DRAFT in the approve queue. Never sends.
  if (method === "GET" && path === "/api/buzzy/scheduled/run") {
    const runnerSecret = process.env.BZ_SCHEDULER_SECRET ?? "";
    const provided = queryValue(fullPath, "secret") ?? "";
    if (!runnerSecret || provided !== runnerSecret) {
      setResponseStatus(event, 403);
      return { error: "Runner secret required", code: "forbidden" };
    }
    const sql = await getSql();
    const due = await dueScheduledJobs(sql, 3);
    const results: Array<{ id: string; draftId?: string; runId?: string; status?: string; error?: string }> = [];
    for (const job of due) {
      try {
        const userId = job.user_id;
        if (job.graph_id) {
          // CR-43 (#597): a graph-armed job starts the flow through the same startRun the
          // Run button uses, so the run stops at every approval gate. No draft, no chat
          // turn, nothing new goes out.
          const fired = await fireOrchestratedJob(sql, job, startRun);
          results.push({ id: job.id, runId: fired.runId, status: fired.status });
          continue;
        }
        const result = await chatLoop({
          userId,
          jobId: null,
          sessionId: null,
          message: job.prompt + "\n\n(This is a scheduled run — produce the draft; it will wait for approval.)",
          jobContext: undefined,
          companyName: null,
          companyFacts: [],
        });
        if (result.ok && result.reply) {
          const draftId = await saveScheduledDraft(sql, job, result.reply);
          await markScheduledRun(sql, job, "draft created: " + draftId);
          results.push({ id: job.id, draftId });
        } else {
          await markScheduledRun(sql, job, "run failed: " + (result.error ?? "unknown"));
          results.push({ id: job.id, error: result.error ?? "unknown" });
        }
      } catch (err) {
        await markScheduledRun(sql, job, "run threw: " + String(err));
        results.push({ id: job.id, error: String(err) });
      }
    }
    return { ok: true, ran: results.length, results };
  }

  // ── Inbox actions (component #4): READ-ONLY digest; sending never exists
  // as an autonomous path. Without a connection: clean not-connected state —
  // the zero-config harness stays fully useful.
  if (method === "GET" && path === "/api/buzzy/inbox/digest") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const conn = await sql`
      SELECT status, last_error FROM buzzy_connections
      WHERE user_id = ${user.id} AND kind = 'email' AND scope = 'read' LIMIT 1
    `;
    if (!conn.length || conn[0].status !== "connected") {
      return { ok: true, connected: false, message: "No mailbox connected yet. Connect one any time — until then, everything else works as usual." };
    }
    if (conn[0].last_error) {
      return { ok: true, connected: true, degraded: true, message: `I can't reach your mailbox right now (${conn[0].last_error}). Reconnect from settings when you can.` };
    }
    return { ok: true, connected: true, items: [], message: "Mailbox connected. Digest items appear here as drafted replies waiting on your approval." };
  }

  // ── GET /api/buzzy/jobs/:id/events — attribution audit trail ─────────
  if (method === "GET" && pathParts?.[2] === "buzzy" && pathParts?.[3] === "jobs" && pathParts?.[5] === "events") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      SELECT actor, action, detail, created_at FROM buzzy_job_events
      WHERE job_id = ${pathParts[4]} AND user_id = ${user.id}
      ORDER BY created_at DESC LIMIT 100
    `;
    return { ok: true, events: rows };
  }

  // ── GET /api/buzzy/export — one-click data export (plan doc 23) ──────
  if (method === "GET" && path === "/api/buzzy/export") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const bundle = await buildExportBundle(sql, user.id);
    return new Response(bundle.stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${bundle.filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  }

  // ── DELETE /api/buzzy/account — one-action, plain-confirmation deletion ─
  if (method === "DELETE" && path === "/api/buzzy/account") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    if (body.confirm !== "delete my business") {
      setResponseStatus(event, 400);
      return { error: 'This removes everything. Send {"confirm":"delete my business"} to proceed.', code: "confirmation_required" };
    }
    const sql = await getSql();
    const receipt = await deleteAccountData(sql, user.id);
    return { ok: true, deleted: receipt };
  }

  // ── Integrations: connection framework (plan doc 23, read-only first) ─
  // One consent moment per connection, plain language, scope as buckets.
  const CONNECTION_CONSENT: Record<string, string> = {
    email: "May I read your email to learn about your customers? You'll see everything I learn, and I'll never send anything without asking.",
    calendar: "May I read your calendar to keep scheduling language realistic? I'll only propose events as drafts, never create them myself.",
    documents: "May I read documents you choose, to learn your templates? New files land in your folder only after you approve them.",
    invoicing: "May I read paid/unpaid status to ground what I know about your customers? I will never write to your invoicing system.",
  };

  if (method === "GET" && path === "/api/buzzy/connections") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      SELECT kind, scope, status, last_error, connected_at, scope_detail
      FROM buzzy_connections WHERE user_id = ${user.id} ORDER BY connected_at DESC
    `;
    const known = Object.keys(CONNECTION_CONSENT);
    return {
      ok: true,
      connections: rows,
      available: known.map((kind) => ({ kind, consent: CONNECTION_CONSENT[kind] })),
    };
  }

  if (method === "POST" && path === "/api/buzzy/connections") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const body = await event.req.json().then((b: any) => (b && typeof b === "object" ? b : {})).catch(() => ({}));
    const kind = typeof body.kind === "string" && CONNECTION_CONSENT[body.kind] ? body.kind : null;
    // Write scope exists ONLY as draft-creation; outward writes do not exist.
    const scope = body.scope === "write" ? "write" : "read";
    if (!kind) {
      setResponseStatus(event, 400);
      return { error: "Unknown integration kind", code: "bad_request" };
    }
    // BZ-F032: the owner selects exactly what is shared (labels/folders/
    // messages) — never a silent full-mailbox grant. Read-only first is the
    // default; the selection is stored so the UI can explain and revoke it.
    const selected = Array.isArray(body.selected)
      ? (body.selected as unknown[]).filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s: string) => s.trim().slice(0, 120)).slice(0, 20)
      : [];
    const scopeDetail = { selected, readOnly: scope === "read" };
    const sql = await getSql();
    await sql`
      INSERT INTO buzzy_connections (id, user_id, kind, scope, status, scope_detail)
      VALUES (${"conn_" + Math.random().toString(36).slice(2, 10)}, ${user.id}, ${kind}, ${scope}, 'connected',
              ${JSON.stringify(scopeDetail)}::jsonb)
      ON CONFLICT (user_id, kind) DO UPDATE SET
        scope = EXCLUDED.scope, status = 'connected', last_error = '', updated_at = now(),
        scope_detail = EXCLUDED.scope_detail
    `;
    return {
      ok: true,
      kind,
      scope,
      selected,
      consent: CONNECTION_CONSENT[kind],
      note: selected.length
        ? `Connected to ${selected.length} selected item${selected.length === 1 ? "" : "s"} — nothing outside that selection is read.`
        : "Connected read-only, but nothing is selected yet — pick the folders or messages you want shared.",
    };
  }

  if (method === "DELETE" && path.startsWith("/api/buzzy/connections/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    await sql`DELETE FROM buzzy_connections WHERE user_id = ${user.id} AND kind = ${path.slice("/api/buzzy/connections/".length)}`;
    return { ok: true };
  }

  // ── GET /api/buzzy/notifications — draft-bearing notification payload ─
  if (method === "GET" && path === "/api/buzzy/notifications") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      SELECT id, title, updated_at FROM buzzy_jobs
      WHERE user_id = ${user.id} AND data->>'draft' IS NOT NULL
        AND data->>'approved' IS DISTINCT FROM 'true'
      ORDER BY updated_at DESC LIMIT 5
    `;
    return {
      ok: true,
      pendingDrafts: rows.length,
      newest: rows[0] ? { title: rows[0].title, jobId: rows[0].id } : null,
    };
  }

  // ── GET /api/buzzy/templates — the owner's template library ─────────
  if (method === "GET" && path === "/api/buzzy/templates") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      SELECT id, company_id, name, kind, structure, created_at
      FROM buzzy_templates WHERE user_id = ${user.id}
      ORDER BY created_at DESC LIMIT 50
    `;
    return { ok: true, templates: rows };
  }

  // ── POST /api/buzzy/templates — upload a .docx, extract its structure ─
  if (method === "POST" && path === "/api/buzzy/templates") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const b64 = typeof body.docxB64 === "string" ? body.docxB64 : "";
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "Uploaded template";
    const companyId = typeof body.companyId === "string" && isCompanyId(body.companyId) ? body.companyId : null;
    if (!b64) {
      setResponseStatus(event, 400);
      return { error: "docxB64 is required", code: "bad_request" };
    }
    let structure;
    try {
      structure = await extractTemplateStructure(new Uint8Array(Buffer.from(b64, "base64")));
    } catch (terr) {
      setResponseStatus(event, 400);
      return { error: terr instanceof Error ? terr.message : "not a readable .docx", code: "bad_file" };
    }
    const sql = await getSql();
    const id = "tpl_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    await sql`
      INSERT INTO buzzy_templates (id, user_id, company_id, name, kind, structure)
      VALUES (${id}, ${user.id}, ${companyId}, ${name}, 'document', ${JSON.stringify(structure)}::jsonb)
    `;
    return { ok: true, template: { id, name, structure } };
  }

  // ── GET /api/buzzy/digest — weekly civilian activity log ────────────
  if (method === "GET" && path === "/api/buzzy/digest") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const weeksRaw = queryValue(fullPath, "weeks");
    const weeks = weeksRaw ? Number(weeksRaw) : 1;
    const sql = await getSql();
    const digest = await buildWeeklyDigest(sql, user.id, {
      weeks: Number.isFinite(weeks) ? weeks : 1,
    });
    return { ok: true, digest };
  }

  // ── GET /api/buzzy/memory — aggregate memory for the Memory page ─────
  if (method === "GET" && path === "/api/buzzy/memory") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }

    const sql = await getSql();
    const facts = await sql`
      SELECT job_id, key, value, updated_at FROM buzzy_user_memory
      WHERE user_id = ${user.id}
      ORDER BY updated_at DESC
      LIMIT 200
    `;
    const messages = await sql`
      SELECT job_id, role, content, created_at FROM buzzy_chat_messages
      WHERE user_id = ${user.id}
      ORDER BY created_at DESC
      LIMIT 100
    `;
    return {
      honchoAvailable: honchoAvailable(),
      // Keys starting "_" are conversation bookkeeping (where one mode's questions
      // are up to), not something remembered about the person.
      facts: facts.filter((r) => !String(r.key ?? "").startsWith("_")).map((r) => ({
        jobId: r.job_id,
        key: r.key,
        value: r.value,
        updatedAt: r.updated_at,
      })),
      messages: messages.map((r) => ({
        jobId: r.job_id,
        role: r.role,
        content: r.content,
        createdAt: r.created_at,
      })),
    };
  }

  // ── PUT /api/buzzy/memory — edit one remembered fact (CR-18) ─────────
  // Account-scope only (jobId null) and `remembered:` keys only, so this can
  // never rewrite a profile field or an ask-preference row — both also live at
  // job_id = NULL. The chat's own writes use the same helpers.
  if (method === "PUT" && path === "/api/buzzy/memory") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const rawJobId = body.jobId;
    const key = typeof body.key === "string" ? body.key.trim().slice(0, 120) : "";
    const value = typeof body.value === "string" ? body.value : "";
    if (rawJobId !== null && rawJobId !== undefined && rawJobId !== "") {
      setResponseStatus(event, 400);
      return { error: "Remembered facts are account-wide; there is no job to edit.", code: "bad_request" };
    }
    if (!isRememberedKey(key)) {
      setResponseStatus(event, 400);
      return { error: "Only facts you asked me to remember can be edited here.", code: "bad_request" };
    }
    const sql = await getSql();
    const result = await updateRememberedFact(sql, user.id, key, value);
    if (!result.ok) {
      setResponseStatus(event, result.code === "cap" ? 409 : 400);
      return { error: result.reason, code: result.code };
    }
    return { ok: true, updated: result.updated, key: result.key, value: result.value };
  }

  // ── DELETE /api/buzzy/memory — forget, with propagation (BZ-F031) ─────
  // Removes remembered facts for one job (or one key). Memory is derived at
  // READ time from buzzy_user_memory, so the next chat turn provably no
  // longer applies the forgotten items. Approved documents and the Library
  // are NOT deleted — forgetting memory never implies deleting the work.
  if (method === "DELETE" && path === "/api/buzzy/memory") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const jobId = typeof body.jobId === "string" && body.jobId.trim() ? body.jobId.trim().slice(0, 120) : null;
    const key = typeof body.key === "string" && body.key.trim() ? body.key.trim().slice(0, 120) : null;
    // A remembered fact is account-wide (job_id NULL), so the page deletes it by
    // key with no jobId. Only `remembered:` keys are admitted: profile defaults
    // and ask-preference rows also sit at job_id NULL and must stay out of reach.
    const accountKey = !jobId && !!key && isRememberedKey(key);
    if (!jobId && !accountKey) {
      setResponseStatus(event, 400);
      return { error: "Tell me which job to forget memory for.", code: "bad_request" };
    }
    const sql = await getSql();
    if (accountKey && key) {
      const forgotten = await deleteRememberedFact(sql, user.id, key);
      return {
        ok: true,
        forgotten,
        note: "That remembered fact is gone and won't be used again. Approved documents and your Library are untouched.",
      };
    }
    const rows = key
      ? await sql`
          DELETE FROM buzzy_user_memory
          WHERE user_id = ${user.id} AND job_id = ${jobId} AND key = ${key}
          RETURNING 1
        `
      : await sql`
          DELETE FROM buzzy_user_memory
          WHERE user_id = ${user.id} AND job_id = ${jobId}
          RETURNING 1
        `;
    return {
      ok: true,
      forgotten: rows.length,
      note: "Those remembered details are gone and won't be used again. Approved documents and your Library are untouched — delete a job or the account for that.",
    };
  }

  // ── GET /api/buzzy/read?url= — the reader view behind Talk's address bar ──
  // A web address typed into "Search or enter a URL" opens here as text: title,
  // readable text and the page's links, fetched by the same SSRF-guarded reader
  // the chat uses (public http(s) pages only). Off in Lockdown.
  if (method === "GET" && path === "/api/buzzy/read") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    try {
      const pm = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${user.id} LIMIT 1`;
      if (pm[0]?.mode === "lockdown") {
        setResponseStatus(event, 403);
        return { ok: false, error: "Reading web pages is off while privacy is set to Lockdown.", code: "lockdown" };
      }
    } catch { /* no table yet: not in Lockdown */ }
    const url = (queryValue(fullPath, "url") ?? "").trim().slice(0, 2000);
    if (!url) {
      setResponseStatus(event, 400);
      return { ok: false, error: "Give me a web address to read.", code: "bad_url" };
    }
    const page = await fetchPageText(url);
    if (!page.ok) {
      setResponseStatus(event, 422);
      return { ok: false, error: page.error, code: page.code };
    }
    const text = page.text ?? "";
    return {
      ok: true,
      url: page.finalUrl ?? url,
      title: page.title || "",
      text: text.slice(0, 40_000),
      truncated: text.length > 40_000,
      links: (page.links ?? []).slice(0, 80),
    };
  }

  // ── /api/buzzy/privacy — the owner's privacy mode, per account ─────────
  // GET → { mode, saved, defaultMode, sharing, words, confirm }. Until the owner chooses,
  // the mode is Advocate everywhere (owner, 2026-11-28: Open now shares boards with
  // everyone, so nobody starts there). PUT { mode } saves it; PUT { mode: "open" } is
  // refused unless it carries confirm: true — the privacy window's "Yes, share my
  // boards". The chat reads the same row on every turn, so Lockdown holds on every
  // device and page. openBoards.ts holds the rules.
  if (path === "/api/buzzy/privacy" && (method === "GET" || method === "PUT")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    if (method === "PUT") {
      let body: unknown = {};
      try { body = await event.req.json(); } catch { /* handled below */ }
      const out = await setPrivacyMode(sql, user.id, body);
      setResponseStatus(event, out.status);
      return out.body;
    }
    const out = await getPrivacyModeReply(sql, user.id);
    return out.body;
  }

  // ── /api/buzzy/model-prefs — the seven model controls, per account ────
  // GET → the account's effective controls, plus the option list this build
  //   understands. PATCH { modelPreference?, provider?, localOnly?,
  //   budgetCapCents? } → validated, saved, and answered with the read-back.
  //
  // The controls existed only in the server policy (modelPolicy read them every
  // turn) and in the console's /api/agent/me/prefs, which speaks agent keys. A
  // person on beezilla.net had no way to set any of them, so the seven promises
  // in #124–#130 were unkeepable despite the machinery being live. This route is
  // the consumer half, on the human session, and it returns exactly what
  // `readModelPrefs` will give the next turn — a panel cannot show a preference
  // the chat loop would ignore.
  //
  // The option labels live here, next to the values, so a renamed control is one
  // edit rather than a page and a server that drift apart.
  if (path === "/api/buzzy/model-prefs" && (method === "GET" || method === "PATCH" || method === "PUT")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();

    const controls = [
      {
        key: "modelPreference",
        // The card is already titled "How BeeZilla answers"; this row asks the
        // narrower question so the page does not say the same thing twice.
        label: "Answer style",
        kind: "choice",
        options: [
          { value: "value", label: "Best value", hint: "the default — good answers without the top price" },
          { value: "thorough", label: "Best quality", hint: "the strongest model it can reach, slower and dearer" },
          { value: "faster", label: "Fastest", hint: "the quickest reply it can get" },
          { value: "cheapest", label: "Lowest cost", hint: "the cheapest model that can still do the job" },
        ],
      },
      {
        key: "localOnly",
        label: "Private — stay on this machine",
        kind: "toggle",
        hint: "only models that run here; nothing leaves your computer",
      },
      {
        key: "provider",
        label: "Preferred provider",
        kind: "text",
        hint: "leave empty to let BeeZilla choose; a name it does not have is ignored, never guessed into",
      },
      {
        key: "budgetCapCents",
        label: "Ask me before I spend more than",
        kind: "money",
        hint: "per calendar month, in dollars; empty means no cap",
      },
    ];

    if (method === "GET") {
      return {
        ok: true,
        policyVersion: MODEL_POLICY_VERSION,
        prefs: await readModelPrefs(sql, user.id),
        controls,
      };
    }

    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* answered below */ }

    const patch =
      body.prefs && typeof body.prefs === "object" && !Array.isArray(body.prefs)
        ? (body.prefs as Record<string, unknown>)
        : body;

    const saved = await writeModelPrefs(sql, user.id, patch);
    if (!saved.ok) {
      setResponseStatus(event, 400);
      return { ok: false, error: saved.error, code: "invalid_preference" };
    }
    return { ok: true, policyVersion: MODEL_POLICY_VERSION, prefs: saved.prefs, controls };
  }

  // ── GET /api/buzzy/profile — account-scoped business profile + defaults ──
  if (method === "GET" && path === "/api/buzzy/profile") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const profile = await getProfile(sql, user.id);
    // The brand kit (CR-45) rides on the same account row set as the profile.
    // The logo is returned with a served address only if the asset is still
    // this account's image; a deleted asset reads as "no logo", not an error.
    const brand = await getBrandKit(sql, user.id);
    const logo = await getBrandKitLogo(sql, user.id, brand);
    return { fields: PROFILE_FIELDS, profile, brand, logo };
  }

  // ── PUT /api/buzzy/profile — save profile fields (closed key set) ──────
  if (method === "PUT" && path === "/api/buzzy/profile") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const values =
      body.fields && typeof body.fields === "object" && !Array.isArray(body.fields)
        ? (body.fields as Record<string, unknown>)
        : {};
    const sql = await getSql();
    // A brand kit (CR-45) is validated as a whole and refused as a whole: one
    // bad colour must not leave the other four fields half-saved.
    let brand: Awaited<ReturnType<typeof getBrandKit>> | undefined;
    let logo: Awaited<ReturnType<typeof getBrandKitLogo>> | null | undefined;
    if (body.brand !== undefined) {
      const result = await saveBrandKit(sql, user.id, body.brand);
      if (!result.ok) {
        setResponseStatus(event, 400);
        return { ok: false, error: result.error, code: "invalid_brand" };
      }
      brand = result.kit;
      logo = await getBrandKitLogo(sql, user.id, result.kit);
    }
    const { saved, rejected } = await saveProfile(sql, user.id, values);
    const profile = await getProfile(sql, user.id);
    return {
      saved,
      rejected,
      profile,
      ...(brand === undefined ? {} : { brand, logo: logo ?? null }),
    };
  }

  // ── POST /api/buzzy/profile/reuse — copy chosen defaults into a job ─────
  if (method === "POST" && path === "/api/buzzy/profile/reuse") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const jobId = typeof body.jobId === "string" && body.jobId ? body.jobId : null;
    const keys = Array.isArray(body.keys)
      ? body.keys.filter((k): k is string => typeof k === "string")
      : [];
    if (!jobId) {
      setResponseStatus(event, 400);
      return { error: "jobId is required", code: "bad_request" };
    }
    const sql = await getSql();
    const { reused, skipped } = await reuseDefaults(sql, user.id, jobId, keys);
    return { reused, skipped };
  }

  // ── GET /api/buzzy/companies — tabs for this account ────────────────
  if (method === "GET" && path === "/api/buzzy/companies") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql<CompanyRow>`
      SELECT id, name, one_liner, website, created_at, updated_at
      FROM buzzy_companies
      WHERE user_id = ${user.id}
      ORDER BY created_at ASC
      LIMIT 50
    `;
    const facts = await companyFacts(sql, user.id);
    return { companies: rows.map((row) => companyPayload(row, facts)) };
  }

  // ── POST /api/buzzy/companies/from-website — proposed card, nothing confirmed ──
  if (method === "POST" && path === "/api/buzzy/companies/from-website") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const read = await readPublicWebsite(body.url);
    if (!read.ok) {
      setResponseStatus(event, read.code === "bad_url" || read.code === "blocked" ? 400 : 422);
      return { error: read.error, code: read.code };
    }
    // The name they typed in the first step stays; the website's own is only used when they gave none.
    const named = read.lines.find((l) => l.key === "name");
    const name = companyName(body.name) || companyName(named?.value) || fallbackCompanyName(read.page);
    const id = `co_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const sql = await getSql();
    const rows = await sql<CompanyRow>`
      INSERT INTO buzzy_companies (id, user_id, name, website)
      VALUES (${id}, ${user.id}, ${name}, ${read.page})
      RETURNING id, name, one_liner, website, created_at, updated_at
    `;
    try {
      for (const line of read.lines) {
        const lineId = `ln_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
        await sql`
          INSERT INTO buzzy_company_facts
            (id, company_id, user_id, fact_key, label, value, status, source_label, source_page, original_value)
          VALUES
            (${lineId}, ${id}, ${user.id}, ${line.key}, ${line.label}, ${line.value},
             'proposed', ${WEBSITE_SOURCE}, ${read.page}, ${line.value})
        `;
      }
    } catch (err) {
      await sql`DELETE FROM buzzy_company_facts WHERE company_id = ${id} AND user_id = ${user.id}`;
      await sql`DELETE FROM buzzy_companies WHERE id = ${id} AND user_id = ${user.id}`;
      throw err;
    }
    const facts = await companyFacts(sql, user.id, id);
    setResponseStatus(event, 201);
    return { company: companyPayload(rows[0], facts) };
  }

  // ── POST /api/buzzy/companies/:id/lines — confirm, edit, or drop one line ──
  const lineMatch = path.match(/^\/api\/buzzy\/companies\/(co_[a-z0-9]{8,32})\/lines$/);
  if (method === "POST" && lineMatch) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const companyId = lineMatch[1];
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const lineId = typeof body.lineId === "string" ? body.lineId : "";
    const action = body.action;
    if (!/^ln_[a-z0-9]{8,32}$/.test(lineId) || (action !== "confirm" && action !== "edit" && action !== "drop")) {
      setResponseStatus(event, 400);
      return { error: "Choose confirm, change, or drop for that line.", code: "bad_request" };
    }
    const edited = action === "edit" ? factValue(body.value) : null;
    if (action === "edit" && !edited) {
      setResponseStatus(event, 400);
      return { error: "Type what this line should say.", code: "bad_request" };
    }
    const sql = await getSql();
    const owned = await sql<CompanyRow>`
      SELECT id, name, one_liner, website, created_at, updated_at
      FROM buzzy_companies
      WHERE id = ${companyId} AND user_id = ${user.id}
    `;
    if (!owned.length) {
      setResponseStatus(event, 404);
      return { error: "Company not found", code: "not_found" };
    }
    const existing = await sql<FactRow>`
      SELECT id, company_id, fact_key, label, value, status, source_label, source_page, original_value
      FROM buzzy_company_facts
      WHERE id = ${lineId} AND company_id = ${companyId} AND user_id = ${user.id}
    `;
    if (!existing.length || existing[0].status === "dropped") {
      setResponseStatus(event, 404);
      return { error: "That line is not on the card.", code: "not_found" };
    }
    const row = existing[0];
    if (action === "drop") {
      await sql`
        UPDATE buzzy_company_facts
        SET status = 'dropped', updated_at = now()
        WHERE id = ${lineId} AND user_id = ${user.id}
      `;
      if (row.fact_key === "does") {
        await sql`
          UPDATE buzzy_companies
          SET one_liner = '', updated_at = now()
          WHERE id = ${companyId} AND user_id = ${user.id} AND one_liner = ${row.value}
        `;
      }
    } else {
      const next = action === "edit" ? (edited as string) : row.value;
      await sql`
        UPDATE buzzy_company_facts
        SET status = 'confirmed', value = ${next}, updated_at = now()
        WHERE id = ${lineId} AND user_id = ${user.id}
      `;
      if (row.fact_key === "name") {
        const renamed = companyName(next);
        if (renamed) {
          await sql`
            UPDATE buzzy_companies
            SET name = ${renamed}, updated_at = now()
            WHERE id = ${companyId} AND user_id = ${user.id}
          `;
        }
      } else if (row.fact_key === "does") {
        await sql`
          UPDATE buzzy_companies
          SET one_liner = ${next.slice(0, 280)}, updated_at = now()
          WHERE id = ${companyId} AND user_id = ${user.id}
        `;
      }
    }
    const fresh = await sql<CompanyRow>`
      SELECT id, name, one_liner, website, created_at, updated_at
      FROM buzzy_companies
      WHERE id = ${companyId} AND user_id = ${user.id}
    `;
    const facts = await companyFacts(sql, user.id, companyId);
    return { company: companyPayload(fresh[0], facts) };
  }

  // ── POST /api/buzzy/companies — add a company by the name the owner uses ──
  if (method === "POST" && path === "/api/buzzy/companies") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const name = companyName(body.name);
    if (!name) {
      setResponseStatus(event, 400);
      return { error: "Type the company name.", code: "bad_request" };
    }
    const id = `co_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const sql = await getSql();
    const rows = await sql<CompanyRow>`
      INSERT INTO buzzy_companies (id, user_id, name)
      VALUES (${id}, ${user.id}, ${name})
      RETURNING id, name, one_liner, website, created_at, updated_at
    `;
    setResponseStatus(event, 201);
    return { company: companyPayload(rows[0]) };
  }

  // ── PATCH /api/buzzy/companies/:id — rename + edit the one-liner ─────
  const patchCompany = path.match(/^\/api\/buzzy\/companies\/(co_[a-z0-9]{8,32})$/);
  if (method === "PATCH" && patchCompany) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const companyId = patchCompany[1];
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const hasName = Object.prototype.hasOwnProperty.call(body, "name");
    const hasOneLiner = Object.prototype.hasOwnProperty.call(body, "one_liner");
    if (!hasName && !hasOneLiner) {
      setResponseStatus(event, 400);
      return { error: "Nothing to update.", code: "bad_request" };
    }
    const name = hasName ? companyName(body.name) : null;
    if (hasName && !name) {
      setResponseStatus(event, 400);
      return { error: "Type the company name.", code: "bad_request" };
    }
    const cleanOneLiner =
      hasOneLiner && typeof body.one_liner === "string"
        // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
        ? body.one_liner.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 280)
        : null;
    const sql = await getSql();
    const owned = await sql<CompanyRow>`
      SELECT id, name, one_liner, website, created_at, updated_at
      FROM buzzy_companies
      WHERE id = ${companyId} AND user_id = ${user.id}
    `;
    if (!owned.length) {
      setResponseStatus(event, 404);
      return { error: "Company not found", code: "not_found" };
    }
    const newName = hasName && name ? name : owned[0].name;
    const newOneLiner = cleanOneLiner !== null ? cleanOneLiner : owned[0].one_liner;
    const updated = await sql<CompanyRow>`
      UPDATE buzzy_companies
      SET name = ${newName}, one_liner = ${newOneLiner}, updated_at = now()
      WHERE id = ${companyId} AND user_id = ${user.id}
      RETURNING id, name, one_liner, website, created_at, updated_at
    `;
    const facts = await companyFacts(sql, user.id, companyId);
    return { company: companyPayload(updated[0], facts) };
  }

  // ── GET /api/buzzy/jobs — list the user's durable jobs ──────────────
  if (method === "GET" && path === "/api/buzzy/jobs") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const companyFilter = queryValue(fullPath, "companyId");
    if (companyFilter) {
      if (!isCompanyId(companyFilter)) {
        setResponseStatus(event, 400);
        return { error: "Unknown company.", code: "bad_company" };
      }
      const owned = await sql`
        SELECT id FROM buzzy_companies WHERE id = ${companyFilter} AND user_id = ${user.id}
      `;
      if (!owned.length) {
        setResponseStatus(event, 404);
        return { error: "Company not found", code: "not_found" };
      }
    }
    // BZ-F037: Archived jobs leave the ACTIVE view but keep documents and
    // history — they return only with ?archived=1.
    const includeArchived = queryValue(fullPath, "archived") === "1";
    const rows = companyFilter
      ? await sql`
          SELECT id, template, title, status, company_id, data, created_at, updated_at,
            (EXISTS (SELECT 1 FROM buzzy_chat_messages m
                      WHERE m.job_id = buzzy_jobs.id AND m.user_id = buzzy_jobs.user_id AND m.role = 'user')
             OR EXISTS (SELECT 1 FROM buzzy_job_events e WHERE e.job_id = buzzy_jobs.id)) AS has_started
          FROM buzzy_jobs
          WHERE user_id = ${user.id} AND company_id = ${companyFilter}
            AND (${includeArchived}::boolean OR status IS DISTINCT FROM 'Archived')
          ORDER BY updated_at DESC
          LIMIT 500
        `
      : await sql`
          SELECT id, template, title, status, company_id, data, created_at, updated_at,
            (EXISTS (SELECT 1 FROM buzzy_chat_messages m
                      WHERE m.job_id = buzzy_jobs.id AND m.user_id = buzzy_jobs.user_id AND m.role = 'user')
             OR EXISTS (SELECT 1 FROM buzzy_job_events e WHERE e.job_id = buzzy_jobs.id)) AS has_started
          FROM buzzy_jobs
          WHERE user_id = ${user.id}
            AND (${includeArchived}::boolean OR status IS DISTINCT FROM 'Archived')
          ORDER BY updated_at DESC
          LIMIT 500
        `;
    return {
      jobs: rows.map((r) => ({
        id: r.id,
        template: r.template,
        title: r.title,
        // A legacy 'Discovering' row says what its own evidence says (see
        // displayJobStatus); the stored column is left alone.
        status: displayJobStatus(r.status, r.has_started === true),
        companyId: typeof r.company_id === "string" ? r.company_id : null,
        data: typeof r.data === "string" ? safeParseJson(r.data) : r.data,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    };
  }

  // ── GET /api/buzzy/jobs/:id — one job, minus its artifact bytes ──────
  // Talk can receive a bare job id (a ?job= link, or a recent-work row that
  // knows only the id) and still owes the reader the same context opener the
  // Library card gets from sessionStorage. The list endpoint carries
  // data.artifact (a base64 .docx), so it is the wrong thing to fetch for one
  // row; this returns the header fields the opener needs and drops the artifact.
  if (method === "GET" && path.startsWith("/api/buzzy/jobs/")) {
    const id = decodeURIComponent(path.slice("/api/buzzy/jobs/".length));
    if (id && !id.includes("/")) {
      const user = await getSessionUserFromHeaders(headersFromEvent(event));
      if (!user) {
        setResponseStatus(event, 401);
        return { error: "Sign in required", code: "signed_out" };
      }
      const sql = await getSql();
      const rows = await sql`
        SELECT id, template, title, status, company_id, data, created_at, updated_at,
          (EXISTS (SELECT 1 FROM buzzy_chat_messages m
                    WHERE m.job_id = buzzy_jobs.id AND m.user_id = buzzy_jobs.user_id AND m.role = 'user')
           OR EXISTS (SELECT 1 FROM buzzy_job_events e WHERE e.job_id = buzzy_jobs.id)) AS has_started
        FROM buzzy_jobs
        WHERE id = ${id} AND user_id = ${user.id}
        LIMIT 1
      `;
      if (!rows.length) {
        setResponseStatus(event, 404);
        return { error: "Job not found", code: "not_found" };
      }
      const r = rows[0];
      const data = typeof r.data === "string" ? safeParseJson(r.data) : r.data;
      if (data && typeof data === "object") delete (data as Record<string, unknown>).artifact;
      return {
        job: {
          id: r.id,
          template: r.template,
          title: r.title,
          status: displayJobStatus(r.status, r.has_started === true),
          companyId: typeof r.company_id === "string" ? r.company_id : null,
          data,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        },
      };
    }
  }

  // ── /api/buzzy/ai-key — the person's own AI key ─────────────────────
  // Owner, 2026-11-18: "Even on the cloud mode, I need to be able to put in my own
  // API key." GET shows what is saved (never the key: provider, model, last four),
  // PUT saves or replaces it (optionally testing it first), DELETE forgets it.
  if (path === "/api/buzzy/ai-key") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const providers = Object.entries(KEY_PROVIDERS).map(([id, p]) => ({ id, label: p.label }));
    if (method === "GET") return { ok: true, key: await keySummary(sql, user.id), providers };
    if (method === "PUT" || method === "POST") {
      let body: Record<string, unknown> = {};
      try { body = (await event.req.json()) as Record<string, unknown>; } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON: { provider, apiKey, model, baseUrl }.", code: "bad_json" };
      }
      const saved = await saveKey(sql, user.id, body);
      if (!saved.ok) {
        setResponseStatus(event, 400);
        return saved;
      }
      // "Does it work?" answered now, with one tiny call on their key, so a typo shows
      // up here and not as a failed reply later.
      let works: boolean | null = null;
      let problem: string | null = null;
      if (body.test === true) {
        const o = await overrideFor(sql, user.id);
        try {
          await withLlmOverride(o, () => chatCompletion([{ role: "user", content: "Reply with the word ok." }], { maxTokens: 8, temperature: 0 }));
          works = true;
        } catch (err) {
          works = false;
          const m = err instanceof Error ? err.message : String(err);
          const code = /\((\d{3})\)/.exec(m)?.[1];
          problem = code === "401" || code === "403" ? "The provider refused that key."
            : code === "404" ? "The provider doesn't know that model name."
            : code === "429" ? "The provider says the key is out of credit or rate-limited."
            : "The provider didn't answer.";
        }
      }
      return { ok: true, key: saved.summary, works, problem };
    }
    if (method === "DELETE") {
      await deleteKey(sql, user.id);
      return { ok: true, key: { saved: false } };
    }
    setResponseStatus(event, 405);
    return { ok: false, error: "Use GET, PUT or DELETE.", code: "method_not_allowed" };
  }

  // ── POST /api/buzzy/board-orchestrate — BeeZilla builds a flow on the Idea Board ──
  // Owner, 2026-11-24: "you should just be able to talk to Beezilla, and that should be
  // all you need to do to make an orchestration." The board sends what the person said
  // and itself in words; the answer streams back as cards and lines the board puts up
  // one by one (boardOrchestrator.ts). Metered like a chat turn: one model call.
  if (method === "POST" && path === "/api/buzzy/board-orchestrate") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event)).catch(() => null);
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    let raw: unknown = null;
    try { raw = await event.req.json(); } catch {
      setResponseStatus(event, 400);
      return { ok: false, error: "Send JSON: { request, map, known }.", code: "bad_json" };
    }
    const input = readBuildRequest(raw);
    if (!input.ok) {
      setResponseStatus(event, 400);
      return { ok: false, error: input.error, code: "bad_request" };
    }
    const quota = await reserveInference({ userId: user.id });
    if (!quota.ok) {
      await recordUsage({ userId: user.id, scope: "inference", units: 0, ms: 0, status: "refused", code: quota.code ?? "quota", model: null });
      setResponseStatus(event, quota.code === "plan_required" ? 402 : 429);
      return { ok: false, error: quota.error, code: quota.code, plan: quota.plan, limit: quota.limit, used: quota.used };
    }
    const ownKey = await overrideFor(await getSql(), user.id);
    return boardBuildResponse(input, (fn) => withLlmOverride(ownKey, fn));
  }

  // ── /api/buzzy/board-recipes — recipes made from a whiteboard selection ──
  if (path === "/api/buzzy/board-recipes" || path.startsWith("/api/buzzy/board-recipes/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const id = path.startsWith("/api/buzzy/board-recipes/") ? decodeURIComponent(path.split("/").pop() || "") : "";
    if (method === "GET" && !id) return { ok: true, recipes: await listBoardRecipes(sql, user.id) };
    if (method === "POST" && !id) {
      let body: Record<string, unknown> = {};
      try { body = (await event.req.json()) as Record<string, unknown>; } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON: { name, graph }.", code: "bad_json" };
      }
      const saved = await saveBoardRecipe(sql, user.id, body);
      if (!saved.ok) {
        setResponseStatus(event, 400);
        return { ok: false, error: saved.error, code: "bad_recipe" };
      }
      return { ok: true, recipe: saved.recipe };
    }
    if (method === "DELETE" && id) {
      const gone = await deleteBoardRecipe(sql, user.id, id);
      if (!gone) setResponseStatus(event, 404);
      return { ok: gone };
    }
    setResponseStatus(event, 405);
    return { ok: false, error: "Use GET, POST or DELETE.", code: "method_not_allowed" };
  }

  // ── /api/buzzy/whiteboards/:id — the Talk page's whiteboard, kept in the account ──
  // Asked 2026-11-18: the board follows the person to any computer, with a simple
  // history to go back to. The person's own boards only; whiteboards.ts has the rules
  // (GET/PUT the board, GET its versions, POST versions/:vid/restore).
  if (path.startsWith("/api/buzzy/whiteboards/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    let body: unknown = undefined;
    if (method === "PUT" || method === "POST") {
      const tooBig = () => {
        setResponseStatus(event, 413);
        return { ok: false, error: `A board saved to your account is up to ${WHITEBOARD_MAX_BYTES / 1048576} MB. Remove a few cards, then it saves again.`, code: "too_big" };
      };
      if (Number(getHeader(event, "content-length") || 0) > WHITEBOARD_MAX_REQUEST_BYTES) return tooBig();
      let raw = "";
      try { raw = await event.req.text(); } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "The board could not be read.", code: "bad_body" };
      }
      if (new TextEncoder().encode(raw).length > WHITEBOARD_MAX_REQUEST_BYTES) return tooBig();
      try { body = raw ? JSON.parse(raw) : {}; } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON: { state, baseRev }.", code: "bad_json" };
      }
    }
    const sql = await getSql();
    const out = await whiteboardRoute(sql, user.id, method, path.slice("/api/buzzy/whiteboards/".length), body);
    setResponseStatus(event, out.status);
    return out.body;
  }

  // ── /api/buzzy/agents — the Zilla agents in the left sidebar ──────────────
  // Owner, 2026-11-21: dedicated helpers, each with a name, a size, a colour and a job;
  // the bee (BeeZilla herself) first, one greyed-out bunny under her, and a plus to add
  // more. The person's own agents only; agents.ts has the rules (list, add, change,
  // remove, POST :id/identity, where they tell an agent its job, and the colonies that
  // agents are grouped into: POST/PATCH/DELETE colonies, PUT layout).
  if (path === "/api/buzzy/agents" || path.startsWith("/api/buzzy/agents/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    let body: unknown = undefined;
    // PUT too: PUT /api/buzzy/agents/layout carries the whole order (agents.ts).
    if (method === "POST" || method === "PATCH" || method === "PUT") {
      const tooBig = () => {
        setResponseStatus(event, 413);
        return { ok: false, error: "That is more than an agent needs. A few sentences are plenty.", code: "too_big" };
      };
      if (Number(getHeader(event, "content-length") || 0) > AGENT_BODY_MAX_BYTES) return tooBig();
      let raw = "";
      try { raw = await event.req.text(); } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "That could not be read.", code: "bad_body" };
      }
      if (new TextEncoder().encode(raw).length > AGENT_BODY_MAX_BYTES) return tooBig();
      try { body = raw ? JSON.parse(raw) : {}; } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON.", code: "bad_json" };
      }
    }
    const sql = await getSql();
    const out = await agentsRoute(sql, user.id, method, path.slice("/api/buzzy/agents".length), body);
    setResponseStatus(event, out.status);
    return out.body;
  }

  // ── /api/buzzy/brain — the brain: one tree for everything that is kept ────────────
  // Owner, 2026-11-23: "/brain at the very core… /knowledge… /systems… assets". The tree, one
  // folder (who works there, its recent conversations), an agent's folders and History, tidy
  // now, make or remove a folder, move a thing. The person's own only; brain.ts has the rules.
  if (path === "/api/buzzy/brain" || path.startsWith("/api/buzzy/brain/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { ok: false, error: "Sign in required", code: "signed_out" };
    }
    let body: unknown = undefined;
    if (method === "POST" || method === "PUT" || method === "DELETE") {
      const tooBig = () => {
        setResponseStatus(event, 413);
        return { ok: false, error: "That is more than a folder needs.", code: "too_big" };
      };
      if (Number(getHeader(event, "content-length") || 0) > AGENT_BODY_MAX_BYTES) return tooBig();
      let raw = "";
      try { raw = await event.req.text(); } catch { raw = ""; }
      if (new TextEncoder().encode(raw).length > AGENT_BODY_MAX_BYTES) return tooBig();
      try { body = raw ? JSON.parse(raw) : {}; } catch {
        setResponseStatus(event, 400);
        return { ok: false, error: "Send JSON.", code: "bad_json" };
      }
    }
    const sql = await getSql();
    const out = await brainRoute(sql, user.id, method, path.slice("/api/buzzy/brain".length), body, {
      path: queryValue(fullPath, "path"),
    });
    setResponseStatus(event, out.status);
    return out.body;
  }

  // ── GET /api/buzzy/search — work search across ALL of the user's companies
  // Matches job titles, captured problem text, and chat message content, so a
  // user can find work by what was said in it, not just its title. Archived
  // jobs stay out. Results carry the company name for the cross-company view.
  if (method === "GET" && path === "/api/buzzy/search") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const check = validateSearchQuery(queryValue(fullPath, "q"));
    // A one-character search is not a search — say so instead of returning an
    // empty 200 that looks like "no matches" (BZ-F019 contract, kept). The rule
    // lives in searchWork.ts, beside the query both this route and the Talk tool
    // (`search_my_work`) run, so the search box and the model cannot disagree.
    if (!check.ok) {
      if (check.code === "bad_query") {
        setResponseStatus(event, 400);
        return { error: check.error, code: check.code };
      }
      return { ok: true, query: "", jobs: [], documents: [], sessions: [], assets: [], totals: { jobs: 0, documents: 0, sessions: 0, assets: 0 } };
    }
    const sql = await getSql();
    const found = await searchWork(sql, user.id, {
      query: check.query,
      type: queryValue(fullPath, "type"), // "jobs" | "documents" | null
      status: queryValue(fullPath, "status"),
    });
    if (!(await lockdownOn(sql, user.id))) void backfillTags(sql, user.id, 4).catch(() => {});     // it asks a model: not in Lockdown
    return found;
  }

  // ── POST /api/buzzy/jobs — upsert a job (durable persistence) ───────
  if (method === "POST" && path === "/api/buzzy/jobs") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const id = typeof body.id === "string" && body.id ? body.id.slice(0, 120) : "";
    if (!id) {
      setResponseStatus(event, 400);
      return { error: "id is required", code: "bad_request" };
    }
    const template = typeof body.template === "string" ? body.template.slice(0, 64) : null;
    const title = typeof body.title === "string" ? body.title.slice(0, 200) : null;
    const status = typeof body.status === "string" ? body.status.slice(0, 64) : null;
    // Missing companyId leaves the column alone so an older client cannot
    // unfile a job. null files it to no company. A string must be ours.
    let companyId: string | null | undefined;
    if (Object.prototype.hasOwnProperty.call(body, "companyId")) {
      if (body.companyId === null || body.companyId === "") companyId = null;
      else if (typeof body.companyId === "string" && isCompanyId(body.companyId)) companyId = body.companyId;
      else {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
    }
    // The row is shared by several surfaces (Library's interview flow, the Sketch
    // canvas, the Studio plan, the research sources, the filed document, the
    // approval). A POST carries only the caller's own keys, so a thin client must
    // never delete a key it did not write: merge into what the row already holds
    // instead of replacing the blob. This is the same jsonb || shape PATCH and
    // /api/buzzy/art already use — a caller that means to blank a key sends it
    // explicitly as null (CR-20).
    const dataObj: Record<string, unknown> =
      body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? { ...(body.data as Record<string, unknown>) }
        : {};
    if (companyId !== undefined) dataObj.companyId = companyId;
    const dataJson = JSON.stringify(dataObj);
    const sql = await getSql();
    if (typeof companyId === "string") {
      const owned = await sql`
        SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}
      `;
      if (!owned.length) {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
    }
    const rows = companyId !== undefined
      ? await sql`
          INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
          VALUES (${id}, ${user.id}, ${template}, ${title}, ${status}, ${companyId}, ${dataJson}::jsonb, now())
          ON CONFLICT (id) DO UPDATE SET
            template = EXCLUDED.template,
            title = EXCLUDED.title,
            status = EXCLUDED.status,
            company_id = EXCLUDED.company_id,
            data = COALESCE(buzzy_jobs.data, '{}'::jsonb) || EXCLUDED.data,
            updated_at = now()
          WHERE buzzy_jobs.user_id = EXCLUDED.user_id
          RETURNING id
        `
      : await sql`
          INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
          VALUES (${id}, ${user.id}, ${template}, ${title}, ${status}, ${dataJson}::jsonb, now())
          ON CONFLICT (id) DO UPDATE SET
            template = EXCLUDED.template,
            title = EXCLUDED.title,
            status = EXCLUDED.status,
            data = COALESCE(buzzy_jobs.data, '{}'::jsonb) || EXCLUDED.data,
            updated_at = now()
          WHERE buzzy_jobs.user_id = EXCLUDED.user_id
          RETURNING id
        `;
    if (!rows.length) {
      setResponseStatus(event, 409);
      return { error: "That job belongs to someone else.", code: "conflict" };
    }
    return { ok: true, id, companyId: companyId === undefined ? undefined : companyId };
  }

  // ── DELETE /api/buzzy/jobs/:id — remove a job (ownership enforced) ──
  if (method === "DELETE" && path.startsWith("/api/buzzy/jobs/")) {
    const id = path.slice("/api/buzzy/jobs/".length);
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    if (!id) {
      setResponseStatus(event, 400);
      return { error: "id is required", code: "bad_request" };
    }
    const sql = await getSql();
    // Attribution event only when the caller actually owns and deletes the job —
    // otherwise a non-owner DELETE attempt would stamp their event onto someone
    // else's job (QA-05 negative, BZ-F002 / #158).
    const deleted = await sql`DELETE FROM buzzy_jobs WHERE id = ${id} AND user_id = ${user.id} RETURNING id`;
    if (deleted.length) {
      await recordJobEvent(sql, id, user.id, "delete", "job deleted by owner");
    }
    // BZ-F037: deletion PROPAGATES per policy and says so. A deleted job takes
    // its messages, remembered facts, documents (+versions) and execution
    // linkage with it; the response spells out scope, including what no
    // consumer delete can touch (backups / legally required audit).
    if (deleted.length) {
      const docId = "doc_" + id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
      const cascade: Record<string, number> = {};
      cascade.messages = (await sql`DELETE FROM buzzy_chat_messages WHERE user_id = ${user.id} AND job_id = ${id} RETURNING 1`).length;
      cascade.memory = (await sql`DELETE FROM buzzy_user_memory WHERE user_id = ${user.id} AND job_id = ${id} RETURNING 1`).length;
      cascade.document_versions = (await sql`DELETE FROM buzzy_document_versions WHERE doc_id = ${docId} RETURNING 1`).length;
      cascade.documents = (await sql`DELETE FROM buzzy_documents WHERE id = ${docId} AND user_id = ${user.id} RETURNING 1`).length;
      return {
        ok: true,
        deleted: { job: 1, ...cascade },
        note: "The job, its conversation, its remembered details and its documents are deleted. This does not reach encrypted backups or legally required audit records, which age out on their own schedule.",
      };
    }
    return { ok: true, deleted: { job: 0 }, note: "Nothing was deleted — that job isn't on your account." };
  }

  // ── PATCH /api/buzzy/jobs/:id — rename the job title ─────────────────
  if (method === "PATCH" && path.startsWith("/api/buzzy/jobs/")) {
    const id = path.slice("/api/buzzy/jobs/".length);
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    if (!id) {
      setResponseStatus(event, 400);
      return { error: "id is required", code: "bad_request" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : null;
    const hasTitle = title !== null;
    if (hasTitle && !title) {
      setResponseStatus(event, 400);
      return { error: "title is required", code: "bad_request" };
    }
    const status = typeof body.status === "string" ? body.status.slice(0, 64) : null;
    const hasStatus = status !== null;
    const hasApproved = typeof body.approved === "boolean";
    const hasDraft = typeof body.draft === "string";
    // BZ-F026: explicit due date, stored exactly as given (ISO with the
    // owner's timezone offset) — never inferred, never silently shifted.
    const hasDueDate = typeof body.dueDate === "string" && !Number.isNaN(Date.parse(body.dueDate));
    if (typeof body.dueDate === "string" && body.dueDate && !hasDueDate) {
      setResponseStatus(event, 400);
      return { error: "That due date didn't parse — use a date like 2026-11-15 or a full ISO timestamp.", code: "bad_date" };
    }
    if (!hasTitle && !hasStatus && !hasApproved && !hasDraft && !hasDueDate) {
      setResponseStatus(event, 400);
      return { error: "Nothing to update.", code: "bad_request" };
    }
    const dataPatch: Record<string, unknown> = {};
    if (hasApproved) dataPatch.approved = body.approved;
    if (hasDraft) dataPatch.draft = body.draft;
    if (hasDueDate) dataPatch.due_date = body.dueDate;
    let executionInfo: { projectId: string; created: boolean } | null = null;
    // CR-85: set when the approve tap derived a follow-through card for this job.
    let followThroughOut: FollowThrough | null = null;
    // CR-85 (reviewer HOLD 17504 §2): set when this PATCH removed the
    // persisted card — an approve that derives nothing, or a revocation. The
    // reply then carries an explicit follow_through: null so the page clears
    // any card still on screen.
    let followThroughCleared = false;
    const sql = await getSql();
    // A stale approval (the text approved is no longer the current version) is refused
    // BEFORE anything is written: the job must not take an approval its document refuses.
    if (hasApproved && body.approved === true && typeof body.draft === "string") {
      const stale = await staleApproval(sql, user.id, id, body.draft);
      if (stale) {
        setResponseStatus(event, 409);
        return {
          error: "That draft changed since you opened it — review the latest version, then approve.",
          code: "stale_version",
          currentVersion: stale.currentVersion,
        };
      }
    }
    const rows = await sql`
      UPDATE buzzy_jobs SET
        title = COALESCE(${title}, title),
        status = COALESCE(${status}, status),
        data = COALESCE(data, '{}'::jsonb) || ${JSON.stringify(dataPatch)}::jsonb,
        updated_at = now()
      WHERE id = ${id} AND user_id = ${user.id}
      RETURNING id, title, status, company_id
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { error: "job not found", code: "not_found" };
    }
    // ── Per-human attribution (multi-owner groundwork) ─────────────────
    if (hasApproved) {
      await recordJobEvent(sql, id, user.id, "approve",
        body.approved === true ? "approved" : "approval revoked");
      await recordTelemetry(sql, { userId: user.id, jobId: id,
        event: body.approved === true ? "approval_recorded" : "reopened",
        props: { action: body.approved === true ? "approve" : "revoke" } });
      // BZ-F015/F017: approval state flows into the document lifecycle —
      // and references the EXACT version being approved (QA-08). When the
      // client supplies the text it approved, a mismatch with the document's
      // current version is a stale approval: reject it, never silently
      // apply it to newer content.
      try {
        const acc = await setDocumentAcceptance(
          sql, user.id, id, body.approved === true,
          typeof body.draft === "string" ? body.draft : null,
        );
        if (!acc.ok) {
          setResponseStatus(event, 409);
          return {
            error: "That draft changed since you opened it — review the latest version, then approve.",
            code: acc.code,
            currentVersion: acc.currentVersion,
          };
        }
      } catch (derr) {
        console.error("[buzzy/documents] acceptance sync failed:", derr instanceof Error ? derr.message : derr);
      }
      // BZ-REUSE-159: on Approve, create (idempotently) the shop-floor board
      // + agent + first ticket under the hood. The durable approval audit
      // (job approval + document accepted_version) is the first_ticket_cut
      // gate — ensureExecutionBoard refuses without it.
      if (body.approved === true) {
        try {
          const exec = await ensureExecutionBoard(sql, user.id, id);
          if (exec.ok) {
            executionInfo = { projectId: exec.execution.projectId, created: exec.created };
          }
        } catch (exerr) {
          // Execution linkage is additive — the approval itself already landed.
          console.error("[buzzy/execution] board creation failed:", exerr instanceof Error ? exerr.message : exerr);
        }
      }
      // CR-85 "Your next steps": derived at the moment of approval, from the
      // exact text the person approved — the document is the only content
      // input. The gate is deterministic (a date survives only as stated;
      // ungrounded wording is labelled, never hidden); a model failure falls
      // back to the derivation, and a document with neither stated dates nor
      // actionable text yields no card at all (silence is honest). This is the
      // SECOND jsonb merge: the dataPatch UPDATE above runs BEFORE the approve
      // block, so follow_through cannot join it (reviewer pin 17488).
      if (body.approved === true) {
        try {
          let ftSource = typeof body.draft === "string" ? body.draft : null;
          if (!ftSource) {
            // The client did not name the text: derive from the version the
            // acceptance just accepted (its own stored text).
            const accDoc = await acceptedDocumentForExecution(sql, user.id, id);
            ftSource = accDoc ? accDoc.content : null;
          }
          if (ftSource && ftSource.trim()) {
            const proposed = await proposeFollowThroughSteps({
              approvedText: ftSource,
              title: typeof rows[0].title === "string" ? String(rows[0].title) : null,
              callChat: (messages, o) =>
                chatCompletion(messages, {
                  // The same light lane as slot extraction (BZ_EXTRACT_MODEL,
                  // flash-lite default): the card's budget is the approve
                  // round trip plus one fast call, never a slow one.
                  model: process.env.BZ_EXTRACT_MODEL?.trim() || "google/gemini-3.1-flash-lite",
                  temperature: 0.2,
                  maxTokens: 600,
                  timeoutMs: 6000,
                  retry: false,
                  ...o,
                }),
            });
            const ft = composeFollowThrough(ftSource, proposed, {
              jobId: id,
              title: typeof rows[0].title === "string" ? String(rows[0].title) : null,
            });
            if (ft) {
              if (ft.calendar_doc) {
                // The dated steps materialize as ONE small calendar document
                // on their own row — the job's canonical document and any
                // calendar-turn row keep their versions, and existing events
                // are never renumbered (re-approve replaces THIS row's version).
                const ics = buildFollowThroughIcs(ft, new Date(), ft.source_title, id);
                await materializeDraft(
                  sql, user.id, id,
                  ft.source_title ? `${ft.source_title} — next steps` : "Next steps",
                  ics,
                  { docId: ft.calendar_doc, type: "calendar", expert: "calendar", creator: user.id },
                );
              }
              await sql`
                UPDATE buzzy_jobs
                SET data = COALESCE(data, '{}'::jsonb) || ${JSON.stringify({ follow_through: ft })}::jsonb,
                    updated_at = now()
                WHERE id = ${id} AND user_id = ${user.id}`;
              followThroughOut = ft;
            }
            // CR-85 (reviewer HOLD 17504 §2): an approve that derives nothing
            // must not leave the PREVIOUS card on file — it would stay on
            // screen, come back on reload and stay in the prompt block.
            // Remove the key (a separate jsonb write AFTER the approve gate,
            // never in the dataPatch UPDATE above — reviewer pin 17488) and
            // let the reply tell the page to clear the card. Fail-safe: a
            // derivation error above leaves the old card alone rather than
            // destroying it on a transient fault.
            if (!followThroughOut) {
              await sql`
                UPDATE buzzy_jobs
                SET data = COALESCE(data, '{}'::jsonb) - 'follow_through',
                    updated_at = now()
                WHERE id = ${id} AND user_id = ${user.id}`;
              followThroughCleared = true;
            }
          }
        } catch (fterr) {
          // Follow-through is additive — the approval itself already landed.
          console.error("[buzzy/follow-through] derivation failed:", fterr instanceof Error ? fterr.message : fterr);
        }
      }
      // CR-85 (reviewer HOLD 17504 §2): revoking approval takes the card with
      // it — the steps were derived for an approved document, and there is no
      // longer an approved one.
      if (body.approved === false) {
        try {
          await sql`
            UPDATE buzzy_jobs
            SET data = COALESCE(data, '{}'::jsonb) - 'follow_through',
                updated_at = now()
            WHERE id = ${id} AND user_id = ${user.id}`;
          followThroughCleared = true;
        } catch (fterr) {
          console.error("[buzzy/follow-through] revoke clear failed:", fterr instanceof Error ? fterr.message : fterr);
        }
      }
    }
    if (hasStatus) {
      await recordJobEvent(sql, id, user.id, "status", String(body.status));
    }
    // ── Company KB derivation (plan doc 23, component #1) ─────────────
    // When a job with a company is approved, its confirmed paper facts
    // (approved-document facts only — never raw chats) become PROPOSED
    // company facts. They stay suggestions until the owner confirms them
    // in the company card — the approval surface stays one-click.
    if (hasApproved && body.approved === true && rows[0].company_id) {
      const cid = rows[0].company_id as string;
      // Customer memory rollup (component #2): rebuilt from approved jobs on
      // every approval — the most recent state always wins.
      try {
        await rebuildCustomerMemory(sql, user.id, cid);
      } catch (merr) {
        console.error("[buzzy] customer memory rebuild failed:", merr instanceof Error ? merr.message : merr);
      }
      const paperFacts = await sql`
        SELECT DISTINCT ON (fact_key) fact_key, label, value
        FROM buzzy_paper_facts
        WHERE user_id = ${user.id} AND company_id = ${cid}
          AND status = 'confirmed' AND value <> ''
        ORDER BY fact_key, updated_at DESC
        LIMIT 12
      `;
      for (const pf of paperFacts) {
        await sql`
          INSERT INTO buzzy_company_facts
            (id, company_id, user_id, fact_key, label, value, status,
             source_label, source_page, original_value)
          VALUES (
            ${"kb_" + pf.fact_key + "_" + id.slice(-8)}, ${cid}, ${user.id},
            ${pf.fact_key}, ${pf.label}, ${pf.value}, 'proposed',
            'from your approved documents', ${id}, ''
          )
          ON CONFLICT (id) DO UPDATE SET
            value = EXCLUDED.value, updated_at = now()
          WHERE buzzy_company_facts.user_id = EXCLUDED.user_id AND buzzy_company_facts.company_id = EXCLUDED.company_id
        `;
      }
    }
    // BZ-J01 (#199): the reminder's executable checks also run on approval,
    // against the approved draft and the answers persisted on the item. They are
    // returned as warnings — they never refuse the approval.
    let reminderChecks: ReturnType<typeof overdueReminderChecks> | undefined;
    let proposalChecks: ReturnType<typeof customerProposalChecks> | undefined;
    let handoverChecks: ReturnType<typeof teamHandoverChecks> | undefined;
    let quoteChecks: ReturnType<typeof quoteComparisonChecks> | undefined;
    let meetingChecksOut: ReturnType<typeof meetingChecks> | undefined;
    if (hasApproved && body.approved === true) {
      const jr = await sql`SELECT data FROM buzzy_jobs WHERE id = ${id} AND user_id = ${user.id} LIMIT 1`;
      const jd = jr.length && jr[0].data && typeof jr[0].data === "object"
        ? (jr[0].data as Record<string, unknown>)
        : {};
      if (jd.starter === "overdue-reminder" || jd.recipe === "overdue-reminder") {
        const approvedDraft = typeof body.draft === "string" ? body.draft : String(jd.draft ?? "");
        reminderChecks = overdueReminderChecks(approvedDraft, reminderOwnerText(jd));
      }
      // BZ-J02 (#200): the proposal's four checks also run on approval, against
      // the approved draft and the answers persisted on the item. Warnings only.
      if (jd.starter === "customer-proposal" || jd.recipe === "customer-proposal") {
        const approvedDraft = typeof body.draft === "string" ? body.draft : String(jd.draft ?? "");
        proposalChecks = customerProposalChecks(approvedDraft, ownerWordsFromJobData(jd));
      }
      // BZ-J03 (#201): the handover's five checks also run on approval, against
      // the approved draft and the answers persisted on the item. Warnings only.
      if (jd.starter === "team-handover" || jd.recipe === "team-handover") {
        const approvedDraft = typeof body.draft === "string" ? body.draft : String(jd.draft ?? "");
        handoverChecks = teamHandoverChecks(approvedDraft, ownerWordsFromJobData(jd));
      }
      // BZ-J04 (#202): the comparison's five checks also run on approval,
      // against the approved draft and the answers persisted on the item.
      // Warnings only.
      if (jd.starter === "quote-comparison" || jd.recipe === "quote-comparison") {
        const approvedDraft = typeof body.draft === "string" ? body.draft : String(jd.draft ?? "");
        quoteChecks = quoteComparisonChecks(approvedDraft, ownerWordsFromJobData(jd));
      }
      // CR-47 (#601): the meeting journey's four checks also run on approval,
      // against the approved draft and the source: the notes on the job, the
      // owner's confirmations, and the persisted answers. Warnings only.
      if (jd.starter === "meeting-capture" || jd.recipe === "meeting-capture") {
        const approvedDraft = typeof body.draft === "string" ? body.draft : String(jd.draft ?? "");
        const source = await meetingSourceText(sql, user.id, id, [ownerWordsFromJobData(jd)]);
        meetingChecksOut = meetingChecks(approvedDraft, source);
      }
    }
    return {
      job: {
        id: rows[0].id,
        title: rows[0].title,
        status: rows[0].status,
        // CR-85: the derived card, so the Approve tap paints it without a
        // second round trip. An explicit null (reviewer HOLD 17504 §2) =
        // this approve derived nothing or approval was revoked — the
        // persisted key is gone and the page must clear any card still on
        // screen. Absent when this PATCH was not an approval at all.
        ...(followThroughOut
          ? { follow_through: followThroughOut }
          : followThroughCleared
            ? { follow_through: null }
            : {}),
      },
      ...(executionInfo ? { execution: executionInfo } : {}),
      ...(reminderChecks ? { reminderChecks } : {}),
      ...(proposalChecks ? { proposalChecks } : {}),
      ...(handoverChecks ? { handoverChecks } : {}),
      ...(quoteChecks ? { quoteChecks } : {}),
      ...(meetingChecksOut ? { meetingChecks: meetingChecksOut } : {}),
    };
  }

  // ── GET /api/buzzy/documents — durable document library (BZ-F015) ────
  // Drafts, ready-for-review and accepted versions are visibly different
  // states; every row is the materialized output, never a reconstructed echo.
  if (method === "GET" && path === "/api/buzzy/documents") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const jobFilter = queryValue(fullPath, "jobId");
    const statusFilter = queryValue(fullPath, "status");
    const offsetRaw = Number(queryValue(fullPath, "offset") ?? "0");
    const offset = Number.isSafeInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
    const rows = await sql`
      SELECT d.id, d.job_id, d.title, d.type, d.status, d.current_version,
             d.expert, d.created_at, d.updated_at,
             (SELECT content FROM buzzy_document_versions v
               WHERE v.doc_id = d.id AND v.version = d.current_version) AS content,
             (SELECT artifact->>'contentType' FROM buzzy_document_versions v
               WHERE v.doc_id = d.id AND v.version = d.current_version) AS original_content_type
      FROM buzzy_documents d
      WHERE d.user_id = ${acting.accountId}
        AND (${jobFilter}::text IS NULL OR d.job_id = ${jobFilter})
        AND (${statusFilter}::text IS NULL OR d.status = ${statusFilter})
      ORDER BY d.updated_at DESC, d.id DESC LIMIT 200 OFFSET ${offset}
    `;
    // The conversation each was written in, so Inspiration can show a picture made there. Only in the
    // person's own list: someone on a team is not told the account owner's conversations.
    const jobIds = acting.accountId === user.id ? [...new Set(rows.map((row) => String(row.job_id ?? "")).filter(Boolean))] : [];
    const writtenIn = jobIds.length ? await sql<{ job_id: string; session_id: string; agent_id: string | null }>`
      SELECT DISTINCT ON (m.job_id) m.job_id, m.session_id, s.agent_id FROM buzzy_chat_messages m
      LEFT JOIN buzzy_sessions s ON s.id = m.session_id AND s.user_id = m.user_id
      WHERE m.user_id = ${user.id} AND m.job_id = ANY(${jobIds}::text[]) AND m.session_id <> ''
      ORDER BY m.job_id, m.created_at DESC
    ` : [];
    const sessionOf = new Map(writtenIn.map((m) => [m.job_id, m]));
    return {
      documents: rows.map((row) => ({
        ...row,
        session_id: sessionOf.get(String(row.job_id ?? ""))?.session_id ?? null,
        // The bot whose conversation that was (null: BeeZilla's own): the Library shows its face.
        agent_id: sessionOf.get(String(row.job_id ?? ""))?.agent_id ?? null,
        original_format: documentArtifactFormat(String(row.original_content_type ?? "")),
      })),
    };
  }

  // ── GET /api/buzzy/documents/:id?version=N — one document, chosen version ─
  const docMatch = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)$/);
  if (method === "GET" && docMatch) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const docs = await sql`
      SELECT id, job_id, title, type, status, current_version, accepted_version, expert, created_at, updated_at
      FROM buzzy_documents WHERE id = ${docMatch[1]} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const versionRaw = queryValue(fullPath, "version");
    const version = versionRaw ? Number(versionRaw) : docs[0].current_version;
    // QA-12: the chosen version is returned exactly as stored — exports and
    // renders always match it; unknown versions are a clean 404, never a
    // silent fall-through to the latest.
    const vrows = await sql`
      SELECT version, content, artifact, created_at FROM buzzy_document_versions
      WHERE doc_id = ${docMatch[1]} AND version = ${Number.isFinite(version) ? version : -1} LIMIT 1
    `;
    if (!vrows.length) {
      setResponseStatus(event, 404);
      return { error: "That version does not exist", code: "not_found" };
    }
    const versions = await sql`
      SELECT version, parent_version, creator, expert, brief_revision, review,
             accepted_at, accepted_by, created_at
      FROM buzzy_document_versions
      WHERE doc_id = ${docMatch[1]} ORDER BY version DESC
    `;
    await recordTelemetry(sql, { userId: user.id, jobId: String(docs[0].job_id ?? ""), docId: docMatch[1],
      event: "retrieved", props: { version: Number(vrows[0].version), status: String(docs[0].status ?? "") } });

    // ── BZ-F020: exports match the CHOSEN version (QA-12) ──────────────
    // format=pdf|docx|md|csv renders THIS version's canonical text on demand —
    // the export can never drift from the version the owner picked.
    const format = (queryValue(fullPath, "format") ?? "").toLowerCase();
    if (format) {
      await recordTelemetry(sql, { userId: user.id, jobId: String(docs[0].job_id ?? ""), docId: docMatch[1],
        event: "exported", props: { format, version: Number(vrows[0].version) } });
      const title = String(docs[0].title ?? "document");
      // CR-52: an infographic stores its grounded spec as the version content, so
      // every export is rendered from that spec rather than from a flattened
      // description. A row whose spec no longer validates is a clean 422 below —
      // never a half-drawn picture.
      const isInfographic = String(docs[0].type ?? "") === "infographic";
      let infoSpec: InfographicSpec | null = null;
      if (isInfographic) {
        try {
          const parsed = JSON.parse(String(vrows[0].content ?? ""));
          const v = validateInfographicSpec(parsed);
          if (v.ok) infoSpec = v.spec;
        } catch {
          infoSpec = null;
        }
      }
      if (isInfographic && !infoSpec) {
        setResponseStatus(event, 422);
        return { error: "This infographic's spec is unreadable, so it cannot be exported. The stored version is untouched.", code: "bad_spec" };
      }
      const text = infoSpec ? infographicToText(infoSpec) : String(vrows[0].content ?? "");
      const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "document";
      const versionTag = `-v${vrows[0].version}`;
      if (format === "xlsx" || format === "pptx") {
        // #783 and BZ026: a sheet and a slide deck are BINARY renders, so no conversion of the
        // stored text can reproduce them. Each version keeps the file that was made for it, and
        // that file is what its link serves: never another version's bytes.
        const refuse = (code: "not_that_file" | "original_file_unavailable") => {
          setResponseStatus(event, 422);
          return {
            error:
              code === "original_file_unavailable"
                ? "The original file was not saved for that version. Create a new spreadsheet or presentation to download it in its original format."
                : format === "xlsx"
                  ? "This document is not a spreadsheet — only a sheet exports as .xlsx. The Word, PDF and Markdown downloads still work."
                  : "This document is not a slide deck — only a presentation exports as .pptx. The Word, PDF and Markdown downloads still work.",
            code,
          };
        };
        const file = (bytesB64: string, contentType: string, filename: string) =>
          new Response(Buffer.from(bytesB64, "base64") as unknown as BodyInit, {
            status: 200,
            headers: {
              "Content-Type": contentType,
              "Content-Disposition": `attachment; filename="${filename}"`,
              "X-Content-Type-Options": "nosniff",
            },
          });
        const own = vrows[0].artifact as DocumentArtifact | null;
        if (own?.bytesB64) {
          if (documentArtifactFormat(own.contentType) !== format) return refuse("not_that_file");
          // The name the card showed, with the version, as every other export names itself.
          const named = String(own.filename || "").replace(/\.(?:xlsx|pptx)$/i, "").replace(/[^a-zA-Z0-9._ -]+/g, "-") || base;
          return file(own.bytesB64, own.contentType, `${named}${versionTag}.${format}`);
        }
        // A document saved before versions kept their files has only the one on its job. That
        // may stand in for the current version, and only when no version kept a file of its own.
        const kept = await sql`
          SELECT 1 AS one FROM buzzy_document_versions
          WHERE doc_id = ${docMatch[1]} AND artifact IS NOT NULL LIMIT 1
        `;
        if (kept.length || Number(vrows[0].version) !== Number(docs[0].current_version)) return refuse("original_file_unavailable");
        const artifactRows = await sql`
          SELECT data->'artifact' AS artifact FROM buzzy_jobs
          WHERE id = ${String(docs[0].job_id ?? "")} AND user_id = ${acting.accountId} LIMIT 1
        `;
        const artifact = (artifactRows[0]?.artifact ?? null) as
          | { filename?: string; bytesB64?: string; contentType?: string }
          | null;
        const wanted =
          format === "xlsx" ? /spreadsheetml\.sheet/i : /presentationml\.presentation/i;
        if (!artifact?.bytesB64 || !wanted.test(String(artifact.contentType ?? ""))) return refuse("not_that_file");
        return file(artifact.bytesB64, String(artifact.contentType), String(artifact.filename || `${base}${versionTag}.${format}`));
      }
      if (format === "md") {
        return new Response(text, {
          status: 200,
          headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${base}${versionTag}.md"` },
        });
      }
      if (format === "svg") {
        if (!infoSpec) {
          setResponseStatus(event, 422);
          return { error: "SVG is only made for infographics; this document exports as PDF, Word, Markdown or CSV.", code: "not_an_infographic" };
        }
        return new Response(renderInfographicSvg(infoSpec), {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Content-Disposition": `attachment; filename="${infographicFilename(infoSpec, "svg").replace(/\.svg$/, "")}${versionTag}.svg"`,
          },
        });
      }
      if (format === "pdf" && infoSpec) {
        const bytes = renderInfographicPdf(infoSpec);
        return new Response(bytes as unknown as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename="${infographicFilename(infoSpec, "pdf").replace(/\.pdf$/, "")}${versionTag}.pdf"`,
          },
        });
      }
      if (format === "pdf") {
        // The renderer reports the pages it actually produced; E's C39 check
        // reads that number rather than trusting a model's claim about length.
        const rendered = renderTextPdfDocument(title, text);
        setResponseHeader(event, "x-bz-pdf-pages", String(rendered.pageCount));
        return new Response(rendered.bytes as unknown as BodyInit, {
          status: 200,
          headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${base}${versionTag}.pdf"` },
        });
      }
      if (format === "docx") {
        // CR-45: the export is the file the person actually downloads from Talk,
        // so it carries the saved brand kit as well as the job artifact does. A
        // kit that cannot be read must never fail the export — no brand is the
        // fallback, exactly like an account with no kit.
        let exportBrand: RenderBrand | undefined;
        try {
          exportBrand = brandForRender(await getBrandKit(sql, acting.accountId));
        } catch {
          exportBrand = undefined;
        }

        // Map canonical text to the typed renderer: headings become sections,
        // table rows become fixed-width text lines (dropping them would hand the
        // lender a Word file missing its stress table). Unsupported shapes are a
        // useful error, never a silent empty file (QA-11).
        const shaped = documentContentFromMarkdown(text, title);
        if (!shaped.ok) {
          setResponseStatus(event, 422);
          return { error: `That version has no readable text to put in a Word file — download the Markdown instead. (${shaped.error})`, code: "empty_document" };
        }
        const rendered = await renderDocument(shaped.content, { brand: exportBrand });
        if (!rendered.ok || !rendered.bytes) {
          setResponseStatus(event, 422);
          if (rendered.error === "empty_document") {
            return { error: "That version has no readable text to put in a Word file — download the Markdown instead.", code: "empty_document" };
          }
          return { error: rendered.error ?? "The Word render failed — the Markdown download still works.", code: "render_failed" };
        }
        return new Response(rendered.bytes as unknown as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": rendered.contentType ?? "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "Content-Disposition": `attachment; filename="${rendered.filename?.replace(/\.docx$/, "") ?? base}${versionTag}.docx"`,
          },
        });
      }
      if (format === "csv") {
        // Real markdown tables only: a pipe row without its separator line is
        // prose, not a table, and exporting it would be a silent fiction.
        const csv = markdownTableToCsv(text);
        if (!csv) {
          setResponseStatus(event, 422);
          return { error: "That version has no table to export — CSV only works for tabular content. This is a value export: formulas are evaluated to their shown values.", code: "no_table" };
        }
        return new Response(csv, {
          status: 200,
          headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${base}${versionTag}.csv"` },
        });
      }
      if (format === "ics") {
        // calendar-dates (stamped, room 15326): a type "calendar" version stores
        // the .ics text itself, so format=ics serves THIS version verbatim —
        // version-exact like every other export — and &event=N rebuilds that
        // one event as its own same-origin single-event .ics. No Google or
        // Outlook compose link is ever built here: a compose URL sends the
        // event out on tap, which this surface must not do.
        if (String(docs[0].type ?? "") !== "calendar") {
          setResponseStatus(event, 422);
          return { error: "Only a calendar document exports as .ics — this one is not a calendar.", code: "not_a_calendar" };
        }
        const stored = String(vrows[0].content ?? "");
        if (!looksLikeCalendarIcs(stored)) {
          setResponseStatus(event, 422);
          return { error: "This calendar's stored version is unreadable, so it cannot be exported. The stored version is untouched.", code: "bad_spec" };
        }
        const eventRaw = queryValue(fullPath, "event");
        if (eventRaw != null && eventRaw !== "") {
          const n = Number(eventRaw);
          if (!Number.isInteger(n) || n < 1) {
            setResponseStatus(event, 400);
            return { error: "The event number must be a whole number starting at 1.", code: "bad_event" };
          }
          const single = singleEventIcs(stored, n);
          if (!single) {
            setResponseStatus(event, 404);
            const held = (stored.match(/BEGIN:VEVENT/g) ?? []).length;
            return { error: `This calendar holds ${held} event${held === 1 ? "" : "s"}; there is no event ${n}.`, code: "event_not_found" };
          }
          return new Response(single, {
            status: 200,
            headers: {
              "Content-Type": "text/calendar; charset=utf-8",
              "Content-Disposition": `attachment; filename="${base}${versionTag}-event-${n}.ics"`,
            },
          });
        }
        return new Response(stored, {
          status: 200,
          headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Content-Disposition": `attachment; filename="${base}${versionTag}.ics"`,
          },
        });
      }
      // PNG is deliberately not a server route: the production image has no
      // rasteriser, and adding one is its own ticket. The artifact page draws its
      // own SVG into a canvas at 2x and downloads that.
      if (format === "png") {
        setResponseStatus(event, 400);
        return {
          error: infoSpec
            ? "PNG is made in the page from the same SVG — open the infographic and use Download PNG. The server exports SVG and PDF."
            : "PNG is only made for infographics.",
          code: "png_in_page",
        };
      }
      setResponseStatus(event, 400);
      const isCalendarDoc = String(docs[0].type ?? "") === "calendar";
      return {
        error: `Unknown format "${format.slice(0, 16)}". Try ${infoSpec ? "svg, pdf, docx, md, or csv" : isCalendarDoc ? "ics" : "pdf, docx, md, or csv"}.`,
        code: "bad_format",
        supported: infoSpec ? ["svg", "pdf", "docx", "md", "csv"] : isCalendarDoc ? ["ics"] : ["pdf", "docx", "md", "csv"],
      };
    }

    return { document: { ...docs[0], content: vrows[0].content, version: vrows[0].version,
      original_format: documentArtifactFormat(String((vrows[0].artifact as DocumentArtifact | null)?.contentType ?? "")) }, versions };
  }

  // ── POST /api/buzzy/documents/:id/edit — owner manual edit (BZ-F016) ──
  // A manual edit materializes a NEW immutable version with manual-edit
  // provenance; an accepted document re-opens for review (QA-20), and the
  // earlier version is kept untouched (QA-12).
  const docEdit = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/edit$/);
  if (method === "POST" && docEdit) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const content = typeof body.content === "string" ? body.content.slice(0, 80000) : "";
    if (!content.trim()) {
      setResponseStatus(event, 400);
      return { error: "Type the document text.", code: "bad_request" };
    }
    const sql = await getSql();
    const docs = await sql<{ id: string; job_id: string | null; title: string; type: string }>`
      SELECT id, job_id, title, type FROM buzzy_documents WHERE id = ${docEdit[1]} AND user_id = ${user.id} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    // Save into THIS row. The derived id (documentIdForJob) is the same for every
    // document that existed before CR-52; an infographic has its own row
    // (`…_infographic`), so deriving the id here would have written the edit into
    // a different document and left the picture unchanged.
    const result = await materializeDraft(sql, user.id, docs[0].job_id ?? docEdit[1], docs[0].title, content, {
      creator: user.id,
      expert: "manual edit",
      docId: String(docs[0].id),
    });
    return {
      ok: true,
      version: result.version,
      changed: result.changed,
      note: result.changed
        ? `Saved as version ${result.version}. The earlier version is kept, and this document is waiting for your review again.`
        : "That matches the current version exactly — nothing new to save.",
    };
  }

  // ── POST /api/buzzy/documents/:id/render — draw a spec without saving it ──
  // CR-52: the artifact page re-renders on every field change. It posts the spec
  // it is editing and gets back exactly the SVG the export would give it, so the
  // browser never carries a second layout implementation that could drift from
  // the server's. Nothing is written: saving is the existing /edit route.
  const docRender = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/render$/);
  if (method === "POST" && docRender) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const sql = await getSql();
    const docs = await sql<{ type: string }>`
      SELECT type FROM buzzy_documents WHERE id = ${docRender[1]} AND user_id = ${user.id} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    if (String(docs[0].type) !== "infographic") {
      setResponseStatus(event, 422);
      return { error: "That document is not an infographic.", code: "not_an_infographic" };
    }
    const v = validateInfographicSpec(body.spec ?? body);
    if (!v.ok) {
      setResponseStatus(event, 400);
      return { error: v.error, code: "invalid_spec" };
    }
    return new Response(renderInfographicSvg(v.spec), {
      status: 200,
      headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
    });
  }

  // ── POST /api/buzzy/documents/:id/card — the infographic as a board card ──
  // CR-52, the last piece of the wiring: the picture the owner approved should be
  // on the board of the conversation that made it, not only in the Library.
  //
  // The PNG comes from the PAGE, because the production image has no rasteriser
  // (that is why format=png refuses with png_in_page): the page draws its own SVG
  // at 2x and posts the data URL, exactly like Sketch files a board. Everything
  // after that is server-side and idempotent: the asset is filed against the job
  // (storeImage dedupes by content hash), and the card id is derived from the
  // document, so pressing the button twice refreshes one card instead of stacking
  // copies. No model call, no Drops, nothing outbound — the owner's own picture
  // onto the owner's own board.
  const docCard = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/card$/);
  if (method === "POST" && docCard) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const sql = await getSql();
    const docs = await sql<{ job_id: string | null; title: string; type: string }>`
      SELECT job_id, title, type FROM buzzy_documents WHERE id = ${docCard[1]} AND user_id = ${user.id} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    if (String(docs[0].type) !== "infographic") {
      setResponseStatus(event, 422);
      return { error: "Only an infographic goes on the board this way.", code: "not_an_infographic" };
    }
    const jobId = String(docs[0].job_id ?? "");
    if (!jobId) {
      setResponseStatus(event, 409);
      return { error: "This infographic isn't on a project, so there is no board to put it on.", code: "no_job" };
    }
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    const parsedShot = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!parsedShot) {
      setResponseStatus(event, 400);
      return { error: "Send the picture as a base64 PNG (dataUrl).", code: "bad_request" };
    }
    const shot = Buffer.from(parsedShot[2] as string, "base64");
    if (shot.byteLength === 0) {
      setResponseStatus(event, 400);
      return { error: "That picture is empty.", code: "bad_request" };
    }
    if (shot.byteLength > 16 * 1024 * 1024) {
      setResponseStatus(event, 413);
      return { error: "That picture is over 16 MB.", code: "too_large" };
    }
    // The board belongs to the CONVERSATION, not the job (whiteboards.ts keys by
    // session), so the session is read back from the turn that made this document.
    // Three places can name it, in order of trust: the turn log (it records the job
    // the turn actually produced), the message rows, and a conversation bound to the
    // job. A job with none of them has no board, and a guessed id would write over
    // somebody else's conversation — refuse by name instead.
    let boardId = "";
    const fromTurn = await sql<{ session_id: string }>`
      SELECT session_id FROM buzzy_turn_log
      WHERE user_id = ${user.id} AND job_id = ${jobId} AND session_id IS NOT NULL AND session_id <> ''
      ORDER BY created_at DESC LIMIT 1
    `;
    boardId = String(fromTurn[0]?.session_id ?? "");
    if (!boardId) {
      const fromMessage = await sql<{ session_id: string }>`
        SELECT session_id FROM buzzy_chat_messages
        WHERE user_id = ${user.id} AND job_id = ${jobId} AND session_id IS NOT NULL AND session_id <> ''
        ORDER BY created_at DESC LIMIT 1
      `;
      boardId = String(fromMessage[0]?.session_id ?? "");
    }
    if (!boardId) {
      const bound = await sql<{ id: string }>`
        SELECT id FROM buzzy_sessions WHERE user_id = ${user.id} AND job_id = ${jobId} LIMIT 1
      `;
      boardId = String(bound[0]?.id ?? "");
    }
    if (!boardId || !(await ownsBoard(sql, user.id, boardId))) {
      setResponseStatus(event, 409);
      return { error: "I can't find the conversation this infographic came from, so there is no board to put it on. Open it from Talk and try again.", code: "no_conversation" };
    }
    const stored = await storeImage(user.id, shot, `infographic-${docCard[1].replace(/^doc_/, "").slice(0, 60)}.png`, parsedShot[1] as string);
    if (!stored.id) {
      setResponseStatus(event, 500);
      return { error: "The picture could not be filed. Nothing was written to the board.", code: "store_failed" };
    }
    await sql`UPDATE buzzy_assets SET job_id = COALESCE(job_id, ${jobId}), session_id = COALESCE(session_id, ${boardId})
      WHERE user_id = ${user.id} AND id = ${stored.id}`;
    // A deduplicated PNG can belong to another project already; keep this
    // document's board filing discoverable without moving that original file.
    await recordProjectImage(sql, user.id, jobId, {
      id: stored.id, name: `infographic-${docCard[1].replace(/^doc_/, "").slice(0, 60)}.png`,
      bytes: stored.bytes, type: parsedShot[1] as string,
    });

    // The card: the same picture the page shows, sized to the board. Width is
    // fixed so a poster and a slide read the same on the board; the height comes
    // from the PNG itself (IHDR) so nothing is stretched.
    const size = pngSizeOf(shot);
    const ratio = size && size.w > 0 ? size.h / size.w : 1.414;
    const w = 420;
    const h = Math.max(140, Math.min(900, Math.round(w * ratio)));
    const card = {
      id: `ig-${createHash("sha256").update(docCard[1]).digest("hex").slice(0, 16)}`,
      kind: "image",
      title: String(docs[0].title ?? "Infographic").slice(0, 90),
      url: `/api/buzzy/assets/${stored.id}`,
      thumb: `/api/buzzy/assets/${stored.id}`,
      contentType: parsedShot[1] as string,
      w,
      h,
    };

    // Place it below whatever is already there, and replace its own older copy in
    // place. Two attempts at most: the second one merges into the copy another
    // computer saved, which is the only way this can lose a race. placeCard keeps the
    // existing card's x/y and the stored viewSet (see whiteboards.ts).
    let placedRev = 0;
    let placed = false;
    for (let attempt = 0; attempt < 2 && !placed; attempt++) {
      const current = await getWhiteboard(sql, user.id, boardId);
      const clean = placeCard(current ? current.state : null, card, { x: body.x, y: body.y });
      if (!clean.ok) {
        setResponseStatus(event, clean.status);
        return { error: clean.error, code: clean.code };
      }
      const saved = await saveWhiteboard(sql, user.id, boardId, clean, current ? current.rev : null);
      if (saved.ok) {
        placedRev = saved.rev;
        placed = true;
      }
    }
    if (!placed) {
      setResponseStatus(event, 409);
      return { error: "The board was being saved on another computer. The picture is filed — press it again in a moment.", code: "board_busy" };
    }
    return {
      ok: true,
      boardId,
      rev: placedRev,
      card: { ...card, url: `/api/buzzy/assets/${stored.id}` },
      boardUrl: `/buzzy/talk?session=${encodeURIComponent(boardId)}`,
      note: `On the board in this conversation as “${String(docs[0].title ?? "Infographic").slice(0, 60)}”.`,
    };
  }

  // ── GET /api/buzzy/documents/:id/diff?from=N&to=M — changed-section summary ──
  const docDiff = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/diff$/);
  if (method === "GET" && docDiff) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const owned = await sql`SELECT id, current_version FROM buzzy_documents WHERE id = ${docDiff[1]} AND user_id = ${acting.accountId} LIMIT 1`;
    if (!owned.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const to = Number(queryValue(fullPath, "to") ?? owned[0].current_version);
    const from = Number(queryValue(fullPath, "from") ?? (to - 1));
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1 || to < 1 || from >= to) {
      setResponseStatus(event, 400);
      return { error: "Pick two versions to compare, like ?from=1&to=2.", code: "bad_request" };
    }
    const vrows = await sql`
      SELECT version, content FROM buzzy_document_versions
      WHERE doc_id = ${docDiff[1]} AND version IN (${from}, ${to})
    `;
    const va = vrows.find((v) => v.version === from);
    const vb = vrows.find((v) => v.version === to);
    if (!va || !vb) {
      setResponseStatus(event, 404);
      return { error: "One of those versions does not exist.", code: "not_found" };
    }
    return { diff: summarizeChanges(String(va.content), String(vb.content), from, to) };
  }

  // ── GET /api/buzzy/documents/:id/pack — "Take the work" bundle (BZ-F021) ─
  // The accepted document + brief/decision summary + provenance + open
  // caveats, assembled owner-side. Sending it externally is a DIFFERENT,
  // separately approved action — this route only packs, never sends.
  const docPack = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/pack$/);
  if (method === "GET" && docPack) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const docs = await sql`
      SELECT id, job_id, title, status, current_version, accepted_version, created_at, updated_at
      FROM buzzy_documents WHERE id = ${docPack[1]} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const doc = docs[0];
    const version = doc.accepted_version ?? doc.current_version;
    const vrows = await sql`
      SELECT version, content, brief_revision, review, accepted_at, accepted_by
      FROM buzzy_document_versions WHERE doc_id = ${doc.id} AND version = ${version} LIMIT 1
    `;
    const v = vrows[0];
    if (!v) {
      setResponseStatus(event, 404);
      return { error: "No readable version on this document.", code: "not_found" };
    }
    const brief = typeof v.brief_revision === "string" ? safeParseJson(v.brief_revision) : (v.brief_revision ?? {});
    const review = Array.isArray(v.review) ? v.review : (typeof v.review === "string" ? (() => { try { return JSON.parse(v.review); } catch { return []; } })() : []);
    return {
      pack: {
        title: doc.title,
        status: doc.status,
        version,
        accepted: doc.status === "accepted" && doc.accepted_version === version,
        content: v.content,
        brief,
        evidence: {
          acceptedAt: v.accepted_at ?? null,
          reviewChecks: (review as Array<{ label?: string; verdict?: string }>).map((c) => ({ label: c.label ?? "", verdict: c.verdict ?? "" })),
        },
        caveats: doc.status === "accepted"
          ? []
          : ["This version is not accepted yet — it is a working draft, not a final document."],
        note: "Packed for you to take. Emailing or sending it to anyone is a separate step you'll be asked about first.",
      },
    };
  }

  // ── POST /api/buzzy/documents/:id/share — explicit, pinned, expiring ──────
  const docShare = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/share$/);
  if (method === "POST" && docShare) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* defaults */ }
    const ttlHours = Math.min(Math.max(Number(body.ttlHours) || 72, 1), 24 * 30);
    const sql = await getSql();
    const docs = await sql`
      SELECT id, status, current_version, accepted_version FROM buzzy_documents
      WHERE id = ${docShare[1]} AND user_id = ${user.id} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const doc = docs[0];
    const version = typeof body.version === "number" ? body.version : (doc.accepted_version ?? doc.current_version);
    // Scoped to REVIEWED versions: you can only share the exact accepted
    // version — never a working draft (QA-16 exact approved version).
    if (doc.status !== "accepted" || version !== doc.accepted_version) {
      setResponseStatus(event, 409);
      return {
        error: "Only the accepted version can be shared. Review and accept it first — sharing a draft is exactly what this gate prevents.",
        code: "not_accepted_version",
        acceptedVersion: doc.accepted_version,
      };
    }
    const modes = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${user.id} LIMIT 1`;
    if (modes[0]?.mode === "lockdown") {
      setResponseStatus(event, 403);
      return { code: "privacy_lockdown", error: "Privacy is set to Lockdown, so nothing leaves BeeZilla. Switch privacy modes on the Talk bar if you want to share this document." };
    }
    // Retry idempotent (QA-16): an active link for the same doc+version is
    // returned, never duplicated.
    const active = await sql`
      SELECT id, token, expires_at FROM buzzy_share_links
      WHERE user_id = ${user.id} AND doc_id = ${doc.id} AND version = ${version}
        AND revoked_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1
    `;
    if (active.length) {
      return { ok: true, created: false, share: { id: active[0].id, token: active[0].token, expiresAt: active[0].expires_at, url: `/api/buzzy/shared/${active[0].token}` } };
    }
    const token = "sh_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const id = "shl_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const inserted = await sql`
      INSERT INTO buzzy_share_links (id, user_id, doc_id, version, token, expires_at)
      VALUES (${id}, ${user.id}, ${doc.id}, ${version}, ${token}, now() + (${ttlHours}::text || ' hours')::interval)
      RETURNING expires_at
    `;
    setResponseStatus(event, 201);
    return { ok: true, created: true, share: { id, token, expiresAt: inserted[0]?.expires_at ?? null, url: `/api/buzzy/shared/${token}` } };
  }

  // ── GET /api/buzzy/shares — the recorded links on this account ──────────
  if (method === "GET" && path === "/api/buzzy/shares") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      SELECT s.id, s.doc_id, s.version, s.expires_at, s.revoked_at, s.created_at, d.title
      FROM buzzy_share_links s JOIN buzzy_documents d ON d.id = s.doc_id
      WHERE s.user_id = ${user.id}
      ORDER BY s.created_at DESC
    `;
    return { shares: rows };
  }

  // ── DELETE /api/buzzy/shares/:id — revoke (turn the link off) ──────────
  if (method === "DELETE" && path.startsWith("/api/buzzy/shares/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      UPDATE buzzy_share_links SET revoked_at = now()
      WHERE id = ${path.slice("/api/buzzy/shares/".length)} AND user_id = ${user.id} AND revoked_at IS NULL
      RETURNING id
    `;
    return { ok: true, revoked: rows.length > 0 };
  }

  // ── POST /api/buzzy/documents/:id/save-as-template — reuse structure (BZ-F018) ─
  // From an ACCEPTED document: save its structure (headings + paragraph
  // shapes) as a reusable template with project/private values replaced by
  // clear variables (QA-14 — a template never smuggles a prior client's
  // facts into the next job). `exclude` terms the owner names are stripped
  // to variables too ("what must not be reused").
  const docTemplate = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/save-as-template$/);
  if (method === "POST" && docTemplate) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* defaults */ }
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 120) : "Reusable structure";
    const exclude = Array.isArray(body.exclude)
      ? body.exclude.filter((x): x is string => typeof x === "string" && x.trim().length > 1).slice(0, 20)
      : [];
    const sql = await getSql();
    const docs = await sql`
      SELECT id, job_id, status, accepted_version, current_version FROM buzzy_documents
      WHERE id = ${docTemplate[1]} AND user_id = ${user.id} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const doc = docs[0];
    // Templates come from ACCEPTED outputs only — same bar as sharing.
    if (doc.status !== "accepted" || doc.accepted_version == null) {
      setResponseStatus(event, 409);
      return { error: "Only an accepted document can become a template — accept the final version first.", code: "not_accepted" };
    }
    const vrows = await sql`
      SELECT content, brief_revision FROM buzzy_document_versions
      WHERE doc_id = ${doc.id} AND version = ${doc.accepted_version} LIMIT 1
    `;
    if (!vrows.length) {
      setResponseStatus(event, 404);
      return { error: "The accepted version is missing.", code: "not_found" };
    }
    const brief = typeof vrows[0].brief_revision === "string"
      ? safeParseJson(vrows[0].brief_revision)
      : (vrows[0].brief_revision ?? {});
    let templateBody = String(vrows[0].content ?? "");
    const variables: string[] = [];
    // Replace each brief value (project/private specifics) with a variable.
    for (const [key, value] of Object.entries(brief as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim().length > 2 && value !== "skipped") {
        const needle = value.trim();
        if (templateBody.includes(needle)) {
          templateBody = templateBody.split(needle).join(`{{${key}}}`);
          variables.push(key);
        }
      }
    }
    // Replace owner-named never-reuse terms.
    exclude.forEach((term, i) => {
      const t = term.trim();
      if (templateBody.toLowerCase().includes(t.toLowerCase())) {
        const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        templateBody = templateBody.replace(re, `{{detail_${i + 1}}}`);
        variables.push(`detail_${i + 1}`);
      }
    });
    const id = "tpl_" + crypto.randomUUID().replace(/-/g, "").slice(0, 10) + Date.now().toString(36);
    await sql`
      INSERT INTO buzzy_templates (id, user_id, company_id, name, kind, structure)
      VALUES (${id}, ${user.id}, NULL, ${name}, 'document',
              ${JSON.stringify({ sourceDocId: doc.id, sourceVersion: doc.accepted_version, body: templateBody, variables })}::jsonb)
    `;
    setResponseStatus(event, 201);
    return {
      ok: true,
      template: { id, name, variables, sourceVersion: doc.accepted_version },
      note: variables.length
        ? "Structure saved with the project-specific parts as blanks — none of this job's private details ride along."
        : "Structure saved. No project-specific values were found to blank out — check it once before reusing.",
    };
  }

  // ── GET /api/buzzy/documents/:id/check-sheet — compact acceptance sheet ──
  // What was produced · what was checked · what remains uncertain · how to use
  // the files. Deterministic; the human decides from this, not from vibes.
  const docSheet = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/check-sheet$/);
  if (method === "GET" && docSheet) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const docs = await sql`
      SELECT id, job_id, title, status, current_version, accepted_version, expert
      FROM buzzy_documents WHERE id = ${docSheet[1]} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const doc = docs[0];
    const version = doc.accepted_version ?? doc.current_version;
    const vrows = await sql`
      SELECT version, content, brief_revision, review, accepted_at FROM buzzy_document_versions
      WHERE doc_id = ${doc.id} AND version = ${version} LIMIT 1
    `;
    const decisions = await sql`
      SELECT version, action, role, note, created_at FROM buzzy_document_decisions
      WHERE doc_id = ${doc.id} AND user_id = ${acting.accountId}
      ORDER BY created_at DESC LIMIT 10
    `;
    const review = (() => {
      const raw = vrows[0]?.review;
      if (Array.isArray(raw)) return raw;
      if (typeof raw === "string") { try { return JSON.parse(raw); } catch { return []; } }
      return [];
    })() as Array<{ label?: string; verdict?: string; detail?: string }>;
    return {
      sheet: {
        produced: { title: doc.title, version, status: doc.status, expert: doc.expert ?? null },
        checked: review.map((c) => ({ label: c.label ?? "", verdict: c.verdict ?? "" })),
        uncertain: review.filter((c) => c.verdict === "warning").map((c) => ({ label: c.label ?? "", detail: c.detail ?? "" })),
        files: {
          markdown: `/api/buzzy/documents/${doc.id}?version=${version}&format=md`,
          pdf: `/api/buzzy/documents/${doc.id}?version=${version}&format=pdf`,
          docx: `/api/buzzy/documents/${doc.id}?version=${version}&format=docx`,
          csv: `/api/buzzy/documents/${doc.id}?version=${version}&format=csv`,
        },
        decisions,
      },
    };
  }

  // ── POST /api/buzzy/documents/:id/decision — Accept / Request changes / Keep draft ─
  // Internal and customer acceptance are DISTINCT records (role). Requesting
  // changes creates a BOUNDED correction note tied to this exact version —
  // one revision request, not a fresh unlimited job.
  const docDecision = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/decision$/);
  if (method === "POST" && docDecision) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const action = body.action;
    if (action !== "accept" && action !== "request_changes" && action !== "keep_draft") {
      setResponseStatus(event, 400);
      return { error: "Choose Accept, Request changes, or Keep as a draft.", code: "bad_action" };
    }
    const role = body.role === "customer" ? "customer" : "internal";
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "";
    if (action === "request_changes" && !note) {
      setResponseStatus(event, 400);
      return { error: "Tell me what to change — a correction needs a specific ask.", code: "note_required" };
    }
    const sql = await getSql();
    // BZ-F034: a teammate acts on the OWNER's account through membership, and
    // the action itself is authorized by role or an explicit delegation (with
    // its cap) — scope is never granted by being signed in.
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const needAction = action === "accept" ? "accept_document" : action === "request_changes" ? "request_changes" : "read";
    const docs = await sql`
      SELECT id, job_id, title, status, current_version, accepted_version
      FROM buzzy_documents WHERE id = ${docDecision[1]} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const doc = docs[0];
    if (needAction !== "read") {
      // The space comes from the owning job, not the document row.
      const spaceRows = doc.job_id
        ? await sql<{ company_id: string | null }>`
            SELECT company_id FROM buzzy_jobs WHERE id = ${String(doc.job_id)} AND user_id = ${acting.accountId} LIMIT 1
          `
        : [];
      const decision = await authorize(sql as never, acting, needAction as never,
        { companyId: spaceRows[0]?.company_id ?? null });
      if (!decision.allowed) {
        setResponseStatus(event, 403);
        return { error: decision.reason, code: "role_denied", role: acting.role, via: decision.via };
      }
    }
    if (action === "accept" && (!Number.isInteger(body.version) || Number(body.version) < 1)) {
      setResponseStatus(event, 400);
      return { error: "Choose the version you reviewed before accepting.", code: "version_required" };
    }
    const version = typeof body.version === "number" ? body.version : (doc.accepted_version ?? doc.current_version);
    // Decisions bind to a version that must exist (and, to accept, the current
    // one — a stale accept is refused, never silently applied).
    const vrows = await sql`
      SELECT content FROM buzzy_document_versions WHERE doc_id = ${doc.id} AND version = ${version} LIMIT 1
    `;
    if (!vrows.length) {
      setResponseStatus(event, 404);
      return { error: "That version does not exist.", code: "not_found" };
    }
    if (action === "accept" && version !== doc.current_version) {
      setResponseStatus(event, 409);
      return {
        error: "That version is not the latest — review the current one before accepting.",
        code: "stale_version",
        currentVersion: doc.current_version,
      };
    }
    if (action === "accept") {
      // One statement locks and compares the current version before recording
      // the decision, so a concurrent revision cannot approve unseen work.
      const reviewedVersion = version;
      const draft = typeof body.draft === "string" ? body.draft : null;
      const accepted = await sql`
        WITH matched AS (
          UPDATE buzzy_documents d
          SET status = CASE WHEN ${role} = 'internal' THEN 'accepted' ELSE d.status END,
              accepted_version = CASE WHEN ${role} = 'internal' THEN ${reviewedVersion} ELSE d.accepted_version END,
              updated_at = CASE WHEN ${role} = 'internal' THEN now() ELSE d.updated_at END
          WHERE d.id = ${doc.id} AND d.user_id = ${acting.accountId}
            AND d.current_version = ${reviewedVersion}
            AND (${draft}::text IS NULL OR EXISTS (
              SELECT 1 FROM buzzy_document_versions v WHERE v.doc_id = d.id
                AND v.version = ${reviewedVersion} AND v.content = ${draft}))
          RETURNING d.id
        ), version_update AS (
          UPDATE buzzy_document_versions v SET accepted_at = now(), accepted_by = ${user.id}
          WHERE ${role} = 'internal' AND v.doc_id IN (SELECT id FROM matched)
            AND v.version = ${reviewedVersion} RETURNING v.doc_id
        )
        INSERT INTO buzzy_document_decisions (doc_id, user_id, version, action, role, note)
        SELECT id, ${acting.accountId}, ${reviewedVersion}, ${action}, ${role}, ${note} FROM matched
        RETURNING doc_id
      `;
      if (!accepted.length) {
        setResponseStatus(event, 409);
        return { error: "That version changed — review the current one before accepting.", code: "stale_version" };
      }
    } else {
      await sql`
        INSERT INTO buzzy_document_decisions (doc_id, user_id, version, action, role, note)
        VALUES (${doc.id}, ${acting.accountId}, ${version}, ${action}, ${role}, ${note})
      `;
    }
    await recordTelemetry(sql, { userId: user.id, jobId: String(doc.job_id ?? doc.id), docId: String(doc.id),
      event: action === "accept" ? "human_accepted" : action === "request_changes" ? "reopened" : "needs_you_answered",
      props: { action, role, version } });
    if (action === "request_changes") {
      await recordJobEvent(sql, String(doc.job_id ?? doc.id), user.id, "correction_requested",
        JSON.stringify({ version, bound: "one revision", note: note.slice(0, 200) }));
    }
    return {
      ok: true,
      decision: { version, action, role },
      note: action === "request_changes"
        ? `Noted — one bounded correction on version ${version}: "${note.slice(0, 120)}". Revise and re-review; this stays tied to that version.`
        : action === "accept"
          ? `Accepted version ${version}${role === "customer" ? " (customer acceptance)" : ""}. Earlier versions stay intact.`
          : "Kept as a draft — nothing is treated as final.",
    };
  }

  // ── Starters (BZ-F028): three outcome-first journeys ──────────────────
  if (method === "GET" && path === "/api/buzzy/starters") {
    return { starters: STARTERS };
  }
  const starterStart = path.match(/^\/api\/buzzy\/starters\/([a-z-]{3,40})\/start$/);
  if (method === "POST" && starterStart) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const starter = getStarter(starterStart[1]);
    if (!starter) {
      setResponseStatus(event, 404);
      return { error: "That starter doesn't exist.", code: "not_found" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* defaults */ }
    const companyId = typeof body.companyId === "string" && isCompanyId(body.companyId) ? body.companyId : null;
    const sql = await getSql();
    if (companyId) {
      const owned = await sql`SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}`;
      if (!owned.length) {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
    }
    const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
    // BZ-J01 (#199) / BZ-J02 (#200): the five discovery answers and the four
    // universal statements live on the work item from its first turn. The start
    // control creates the shell; the conversation fills these in. An API client
    // may hand over answers it already holds. Every configured journey gets its
    // own questions by id — the reminder's five, the proposal's five — not just
    // whichever one was wired first.
    const discoveryQuestions = discoveryFor(starter.id);
    const answerMap = (value: unknown, ids: string[]): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!value || typeof value !== "object" || Array.isArray(value)) return out;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (ids.includes(k) && typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, 300);
      }
      return out;
    };
    const discovery = answerMap(body.discovery, discoveryQuestions.map((q) => q.id));
    const statements = answerMap(body.statements, [...STATEMENT_IDS, ...DEEPENING_IDS]);
    await sql`
      INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
      VALUES (${jobId}, ${user.id}, ${starter.playbook}, ${starter.name}, 'Not started', ${companyId},
              ${JSON.stringify({
                starter: starter.id,
                outcome: starter.outcome,
                boundary: starter.boundary,
                discoveryQuestions,
                discovery,
                // BRIEF 2 (room 15412 item 1): provenance. These ids came from
                // the owner's submitted form, verbatim — they count as
                // owner-stated by construction. Values the extractor writes
                // later carry no tag and must show their date and figure tokens
                // in the owner's own turns before a repair trusts them.
                discovery_form: Object.keys(discovery),
                statements,
              })}::jsonb, now())
    `;
    // QA bug 3: the first question must survive a reload. Seed it as the
    // job's opening assistant row (session_id stays NULL — see the helper).
    // Best-effort: the job row above is the contract; a failed seed degrades
    // to the pre-fix opener, it must not 500 a start whose job already exists.
    try {
      await seedFirstQuestion(sql, { userId: user.id, jobId, content: starter.firstQuestion });
    } catch (err) {
      console.error("[buzzy] first-question seed failed", { jobId, err });
    }
    await recordTelemetry(sql, { userId: user.id, jobId, event: "project_started",
      props: { starter: starter.id, playbook: starter.playbook } });
    setResponseStatus(event, 201);
    return {
      ok: true,
      job: { id: jobId, title: starter.name, status: "Not started", starter: starter.id },
      firstQuestion: starter.firstQuestion,
      boundary: starter.boundary,
      ...(discoveryQuestions.length ? { discovery: discoveryQuestions } : {}),
    };
  }

  // ── POST /api/buzzy/jobs/:id/repeat — clone structure, ask fresh inputs ──
  // BZ-F029: repeating a job copies the playbook/template and permitted
  // reusable structure — NEVER the old approval, draft or document. The new
  // job starts 'Not started' and explicitly asks for a fresh time period,
  // party details and changed goals.
  const jobRepeat = path.match(/^\/api\/buzzy\/jobs\/([A-Za-z0-9_-]{3,120})\/repeat$/);
  if (method === "POST" && jobRepeat) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql<{ id: string; template: string | null; title: string | null; company_id: string | null; data: unknown }>`
      SELECT id, template, title, company_id, data FROM buzzy_jobs
      WHERE id = ${jobRepeat[1]} AND user_id = ${user.id} LIMIT 1
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { error: "Job not found", code: "not_found" };
    }
    const src = rows[0];
    const srcData = typeof src.data === "string" ? safeParseJson(src.data) : (src.data ?? {});
    const starterId = typeof (srcData as Record<string, unknown>).starter === "string"
      ? String((srcData as Record<string, unknown>).starter) : null;
    const starter = starterId ? getStarter(starterId) : undefined;
    const newId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
    const title = `${(src.title ?? "Job").slice(0, 60)} (repeat)`;
    await sql`
      INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
      VALUES (${newId}, ${user.id}, ${src.template}, ${title}, 'Not started', ${src.company_id},
              ${JSON.stringify({
                repeatedFrom: src.id,
                starter: starterId,
                outcome: starter?.outcome ?? null,
                freshInputsRequired: [
                  "the new time period",
                  "party-specific details (who/what this run is for)",
                  "any changed goals or scope",
                ],
                approved: false,
              })}::jsonb, now())
    `;
    // QA bug 3: same seeding as the start route — a reload after Repeat must
    // show the same opener the person saw at creation. The string below is
    // the single source for both the seed and the response body.
    const firstQuestion = "Same kind of job as before — what time period is this for, who is it for, and what's changed?";
    try {
      await seedFirstQuestion(sql, { userId: user.id, jobId: newId, content: firstQuestion });
    } catch (err) {
      console.error("[buzzy] first-question seed failed", { jobId: newId, err });
    }
    setResponseStatus(event, 201);
    return {
      ok: true,
      job: { id: newId, title, status: "Not started", repeatedFrom: src.id },
      firstQuestion,
      note: "The structure came across. The old approval, draft and files did not — this run needs your fresh answers and a new approval.",
    };
  }

  // ── Team (BZ-F041): invitations, membership, scoped access ────────────
  // Members are real signed-in accounts. The owner's data stays keyed by the
  // owner's id; a member request resolves to it THROUGH membership. Every
  // owner-only action is gated by canPerform(), not by prose.
  // Selection is an explicit write. Joining a team never changes this cookie.
  if (path === "/api/buzzy/team/account" && (method === "GET" || method === "POST")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    let selected = requestedTeamAccount(event, user.id) || user.id;
    if (method === "POST") {
      const origin = getHeader(event, "origin");
      if (origin && origin !== new URL(event.req.url).origin) {
        setResponseStatus(event, 403);
        return { error: "Choose an account from BeeZilla.", code: "bad_origin" };
      }
      const body = await event.req.json().catch(() => null) as { owner?: unknown } | null;
      if (!body || typeof body.owner !== "string" || !body.owner) {
        setResponseStatus(event, 400);
        return { error: "Choose My account or a team.", code: "account_required" };
      }
      const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, body.owner);
      selected = acting.accountId;
      setCookie(event, TEAM_ACCOUNT_COOKIE, JSON.stringify({ userId: user.id, ownerId: selected }), {
        path: "/api/buzzy", httpOnly: true, sameSite: "strict", secure: new URL(event.req.url).protocol === "https:",
      });
    }
    const teams = await sql`
      SELECT m.owner_user_id, m.role, u.email, u.name
      FROM buzzy_team_members m JOIN "user" u ON u.id = m.owner_user_id
      WHERE m.member_user_id = ${user.id} AND m.status = 'active'
      ORDER BY u.email, m.owner_user_id
    `;
    const accounts = [
      { accountId: user.id, email: user.email ?? null, name: "My account", role: "owner" },
      ...teams.map((m) => ({ accountId: m.owner_user_id, email: m.email, name: m.name, role: m.role })),
    ];
    if (selected === "self") selected = user.id;
    return { ok: true, selectedAccount: selected, accounts,
      available: accounts.some((a) => a.accountId === selected) };
  }

  if (path === "/api/buzzy/team" && method !== "POST") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const own = await sql`
      SELECT id, email, role, status, invited_at, accepted_at
      FROM buzzy_team_members WHERE owner_user_id = ${acting.accountId}
      ORDER BY invited_at DESC
    `;
    const belonging = await sql`
      SELECT m.id, m.owner_user_id, m.role, m.status, m.accepted_at, u.name AS owner_name, u.email AS owner_email
      FROM buzzy_team_members m JOIN "user" u ON u.id = m.owner_user_id
      WHERE m.member_user_id = ${user.id} AND m.status = 'active'
      ORDER BY u.email, m.owner_user_id
    `;
    return {
      ok: true,
      acting: { accountId: acting.accountId, role: acting.role, isOwner: acting.role === "owner",
        canManageTeam: canPerform(acting.role, "manage_team") },
      accounts: [
        { accountId: user.id, email: user.email ?? null, name: "My account", role: "owner" },
        ...belonging.map((m) => ({ accountId: m.owner_user_id, email: m.owner_email, name: m.owner_name, role: m.role })),
      ],
      members: own,
      memberOf: belonging,
      roles: {
        owner: Array.from(new Set([...TEAM_ACTIONS])),
        admin: TEAM_ACTIONS.filter((a) => canPerform("admin", a)),
        member: TEAM_ACTIONS.filter((a) => canPerform("member", a)),
        reviewer: TEAM_ACTIONS.filter((a) => canPerform("reviewer", a)),
      },
      note: "Each teammate signs in with their own email. Nobody shares a magic link.",
    };
  }

  if (method === "POST" && path === "/api/buzzy/team/invite") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const deny = guard("manage_team", acting);
    if (deny) {
      setResponseStatus(event, 403);
      return { error: deny, code: "role_denied", role: acting.role };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase().slice(0, 200) : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setResponseStatus(event, 400);
      return { error: "Give me one email address to invite.", code: "bad_email" };
    }
    const role: MemberRole = body.role === "admin" || body.role === "reviewer" ? body.role : "member";
    if (email === (user.email ?? "").toLowerCase()) {
      setResponseStatus(event, 400);
      return { error: "That's your own address — you're already the owner.", code: "bad_email" };
    }
    const existing = await sql`
      SELECT id, status FROM buzzy_team_members
      WHERE owner_user_id = ${acting.accountId} AND email = ${email} LIMIT 1
    `;
    const memberId = existing.length ? String(existing[0].id) : `tm_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    if (existing.length) {
      await sql`
        UPDATE buzzy_team_members SET role = ${role}, status = 'invited',
          invited_at = now(), accepted_at = NULL, member_user_id = NULL
        WHERE id = ${memberId} AND owner_user_id = ${acting.accountId}
      `;
    } else {
      await sql`
        INSERT INTO buzzy_team_members (id, owner_user_id, email, role, status)
        VALUES (${memberId}, ${acting.accountId}, ${email}, ${role}, 'invited')
      `;
    }
    const token = crypto.randomUUID().replace(/-/g, "");
    await sql`
      INSERT INTO buzzy_team_invites (token, member_id, expires_at)
      VALUES (${token}, ${memberId}, now() + interval '7 days')
    `;
    await recordTelemetry(sql, { userId: acting.accountId, event: "project_started",
      props: { kind: "team_invite", role } });
    setResponseStatus(event, 201);
    return {
      ok: true,
      member: { id: memberId, email, role, status: "invited" },
      // No mail channel is wired on this deployment — hand back the link and
      // say so, instead of claiming an email went out.
      inviteUrl: `/buzzy/join?token=${token}`,
      note: "Invitation created. No email was sent (this deployment has no delivery channel) — send this link to them yourself. It expires in 7 days.",
      expiresInDays: 7,
    };
  }

  if (method === "POST" && path === "/api/buzzy/team/accept") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const token = typeof body.token === "string" ? body.token.trim().slice(0, 80) : "";
    if (!token) {
      setResponseStatus(event, 400);
      return { error: "That invitation link is missing its token.", code: "bad_token" };
    }
    const sql = await getSql();
    const invites = await sql`
      SELECT i.token, i.member_id, i.expires_at, i.used_at, m.owner_user_id, m.email, m.role, m.status
      FROM buzzy_team_invites i JOIN buzzy_team_members m ON m.id = i.member_id
      WHERE i.token = ${token} LIMIT 1
    `;
    if (!invites.length) {
      setResponseStatus(event, 404);
      return { error: "That invitation doesn't exist.", code: "not_found" };
    }
    const inv = invites[0];
    if (inv.used_at) {
      setResponseStatus(event, 409);
      return { error: "That invitation was already used.", code: "already_used" };
    }
    if (new Date(String(inv.expires_at)).getTime() < Date.now()) {
      setResponseStatus(event, 409);
      return { error: "That invitation has expired — ask for a new one.", code: "expired" };
    }
    if (String(inv.email).toLowerCase() !== (user.email ?? "").toLowerCase()) {
      setResponseStatus(event, 403);
      return {
        error: `This invitation is for ${inv.email}. Sign in with that address to accept it.`,
        code: "wrong_account",
      };
    }
    if (String(inv.owner_user_id) === user.id) {
      setResponseStatus(event, 409);
      return { error: "You already own this account.", code: "already_owner" };
    }
    const activated = await sql`
      UPDATE buzzy_team_members SET member_user_id = ${user.id}, status = 'active', accepted_at = now()
      WHERE id = ${inv.member_id} AND status = 'invited'
        AND EXISTS (SELECT 1 FROM buzzy_team_invites i
          WHERE i.token = ${token} AND i.member_id = buzzy_team_members.id
            AND i.used_at IS NULL AND i.expires_at > now())
      RETURNING id
    `;
    if (!activated.length) {
      setResponseStatus(event, 409);
      return { error: "That invitation is no longer available — ask for a new one.", code: "invite_unavailable" };
    }
    await sql`UPDATE buzzy_team_invites SET used_at = now() WHERE token = ${token}`;
    return {
      ok: true,
      joined: { accountId: String(inv.owner_user_id), role: String(inv.role) },
      note: `You joined as ${inv.role}. You'll work inside that account with your own sign-in.`,
    };
  }

  const teamMember = path.match(/^\/api\/buzzy\/team\/(tm_[A-Za-z0-9]{8,32})$/);
  if (method === "DELETE" && teamMember) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const deny = guard("manage_team", acting);
    if (deny) {
      setResponseStatus(event, 403);
      return { error: deny, code: "role_denied", role: acting.role };
    }
    const rows = await sql`
      WITH revoked AS (
        UPDATE buzzy_team_members SET status = 'revoked', member_user_id = NULL
        WHERE id = ${teamMember[1]} AND owner_user_id = ${acting.accountId}
        RETURNING id, email, role
      ), revoked_delegations AS (
        UPDATE buzzy_delegations SET revoked_at = now()
        WHERE member_id IN (SELECT id FROM revoked) AND revoked_at IS NULL
      )
      SELECT id, email, role FROM revoked
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { error: "That teammate isn't on your account.", code: "not_found" };
    }
    await sql`DELETE FROM buzzy_team_invites WHERE member_id = ${teamMember[1]}`;
    return { ok: true, revoked: rows[0], note: "Access removed. Their own account and their own work are untouched." };
  }

  // Proof that scoping works: what this sign-in can see, and why.
  if (method === "GET" && path === "/api/buzzy/team/scope") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const jobs = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = ${acting.accountId}
    `;
    const docs = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM buzzy_documents WHERE user_id = ${acting.accountId}
    `;
    return {
      ok: true,
      acting: { accountId: acting.accountId, role: acting.role, membershipId: acting.membershipId },
      visible: { jobs: Number(jobs[0]?.n ?? 0), documents: Number(docs[0]?.n ?? 0) },
      can: TEAM_ACTIONS.filter((a) => canPerform(acting.role, a)),
      cannot: TEAM_ACTIONS.filter((a) => !canPerform(acting.role, a)).map((a) => ({
        action: a, reason: denialReason(acting.role, a),
      })),
    };
  }

  // ── Delegations (BZ-F034): grant one action, in one space, under a cap ──
  const delegationCreate = path.match(/^\/api\/buzzy\/team\/(tm_[A-Za-z0-9]{8,32})\/delegations$/);
  if (method === "POST" && delegationCreate) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const deny = guard("manage_team", acting);
    if (deny) {
      setResponseStatus(event, 403);
      return { error: deny, code: "role_denied", role: acting.role };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const action = typeof body.action === "string" && (DELEGATABLE as readonly string[]).includes(body.action)
      ? body.action : "";
    if (!action) {
      setResponseStatus(event, 400);
      return { error: `Choose one of: ${DELEGATABLE.join(", ")}.`, code: "bad_action" };
    }
    const member = await sql`
      SELECT id, email, role, status FROM buzzy_team_members
      WHERE id = ${delegationCreate[1]} AND owner_user_id = ${acting.accountId} LIMIT 1
    `;
    if (!member.length) {
      setResponseStatus(event, 404);
      return { error: "That teammate isn't on your account.", code: "not_found" };
    }
    if (String(member[0].status) !== "active") {
      setResponseStatus(event, 409);
      return { error: "That teammate hasn't accepted the invitation yet.", code: "not_active" };
    }
    const scopeCompanyId = typeof body.companyId === "string" && isCompanyId(body.companyId) ? body.companyId : null;
    if (scopeCompanyId) {
      const owned = await sql`SELECT id FROM buzzy_companies WHERE id = ${scopeCompanyId} AND user_id = ${acting.accountId}`;
      if (!owned.length) {
        setResponseStatus(event, 400);
        return { error: "That business space isn't on your account.", code: "bad_company" };
      }
    }
    const maxAmount = Number.isFinite(Number(body.maxAmountCents)) ? Math.max(0, Math.floor(Number(body.maxAmountCents))) : null;
    const days = Number.isFinite(Number(body.expiresInDays)) ? Math.min(365, Math.max(1, Math.floor(Number(body.expiresInDays)))) : null;
    const id = `dl_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await sql`
      INSERT INTO buzzy_delegations (id, member_id, owner_user_id, action, scope_company_id, max_amount_cents, expires_at)
      VALUES (${id}, ${delegationCreate[1]}, ${acting.accountId}, ${action}, ${scopeCompanyId}, ${maxAmount},
              ${days ? new Date(Date.now() + days * 86400000).toISOString() : null})
    `;
    setResponseStatus(event, 201);
    return {
      ok: true,
      delegation: { id, action, scopeCompanyId, maxAmountCents: maxAmount, expiresInDays: days },
      note: `Delegated ${action.replace(/_/g, " ")}${scopeCompanyId ? " in that business space" : " across the account"}${maxAmount != null ? `, capped at ${(maxAmount / 100).toFixed(2)}` : ""}. It applies only to that action — nothing else is implied.`,
    };
  }

  const delegationList = path.match(/^\/api\/buzzy\/team\/(tm_[A-Za-z0-9]{8,32})\/delegations$/);
  if (method === "GET" && delegationList) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const member = await sql`
      SELECT id FROM buzzy_team_members WHERE id = ${delegationList[1]} AND owner_user_id = ${acting.accountId} LIMIT 1
    `;
    if (!member.length) {
      setResponseStatus(event, 404);
      return { error: "That teammate isn't on your account.", code: "not_found" };
    }
    const rows = await sql`
      SELECT id, action, scope_company_id, max_amount_cents, expires_at, revoked_at, created_at
      FROM buzzy_delegations WHERE member_id = ${delegationList[1]}
      ORDER BY created_at DESC
    `;
    return { ok: true, delegations: rows, delegatable: DELEGATABLE };
  }

  const delegationDelete = path.match(/^\/api\/buzzy\/team\/delegations\/(dl_[A-Za-z0-9]{8,32})$/);
  if (method === "DELETE" && delegationDelete) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null,
      requestedTeamAccount(event, user.id));
    const deny = guard("manage_team", acting);
    if (deny) {
      setResponseStatus(event, 403);
      return { error: deny, code: "role_denied", role: acting.role };
    }
    const rows = await sql`
      UPDATE buzzy_delegations SET revoked_at = now()
      WHERE id = ${delegationDelete[1]} AND owner_user_id = ${acting.accountId} AND revoked_at IS NULL
      RETURNING id, action
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { error: "That delegation isn't active on your account.", code: "not_found" };
    }
    return { ok: true, revoked: rows[0], note: "Delegation revoked — that action needs the owner or an admin again." };
  }

  // ── Recipes (BZ-J04…J11): configured business playbooks ───────────────
  // A recipe is discoverable, startable, and its boundary is checkable BEFORE
  // anything is accepted or sent. Boundaries are enforced in code, not prose.
  if (method === "GET" && path === "/api/buzzy/recipes") {
    return {
      universalStatements: UNIVERSAL_STATEMENTS,
      recipes: RECIPES.map((r) => ({
        id: r.id, name: r.name, outcome: r.outcome, playbook: r.playbook,
        discovery: r.discovery, discoveryIds: r.discoveryIds ?? null,
        checklist: r.checklist,
        permittedSources: r.permittedSources, tools: r.tools,
        outputContract: r.outputContract, domainChecks: r.domainChecks,
        boundary: r.boundary, firstQuestion: r.firstQuestion,
        configured: validateRecipe(r).length === 0,
      })),
    };
  }

  const recipeStart = path.match(/^\/api\/buzzy\/recipes\/([a-z0-9-]{3,48})\/start$/);
  if (method === "POST" && recipeStart) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const recipe = getRecipe(recipeStart[1]);
    if (!recipe) {
      setResponseStatus(event, 404);
      return { error: "That recipe doesn't exist.", code: "not_found" };
    }
    const problems = validateRecipe(recipe);
    if (problems.length) {
      setResponseStatus(event, 400);
      return { error: "This recipe is not fully configured.", code: "recipe_incomplete", problems };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* defaults */ }
    const companyId = typeof body.companyId === "string" && isCompanyId(body.companyId) ? body.companyId : null;
    const sql = await getSql();
    if (companyId) {
      const owned = await sql`SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}`;
      if (!owned.length) {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
    }
    const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
    // BZ-J01 (#199) / BZ-J02 (#200): same shape as the starter — questions and
    // any answers the client already holds travel with the work item. A recipe
    // that is also a configured starter (the reminder, the proposal) persists its
    // id under BOTH keys: the rules reader and the approval checks accept either.
    const discoveryQuestions = discoveryFor(recipe.id);
    const starterId = getStarter(recipe.id)?.id ?? null;
    const answerMap = (value: unknown, ids: string[]): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!value || typeof value !== "object" || Array.isArray(value)) return out;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (ids.includes(k) && typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, 300);
      }
      return out;
    };
    const discovery = answerMap(body.discovery, discoveryQuestions.map((q) => q.id));
    const statements = answerMap(body.statements, [...STATEMENT_IDS, ...DEEPENING_IDS]);
    await sql`
      INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
      VALUES (${jobId}, ${user.id}, ${recipe.playbook}, ${recipe.name}, 'Not started', ${companyId},
              ${JSON.stringify({
                recipe: recipe.id,
                ...(starterId ? { starter: starterId } : {}),
                outcome: recipe.outcome, boundary: recipe.boundary,
                outputContract: recipe.outputContract,
                discoveryQuestions,
                discovery,
                // BRIEF 2 (room 15412 item 1): provenance, same as the starter
                // route — these ids are the owner's typed form answers, verbatim.
                discovery_form: Object.keys(discovery),
                statements,
              })}::jsonb, now())
    `;
    // QA bug 3: the first question must survive a reload. Seed it as the
    // job's opening assistant row (session_id stays NULL — see the helper).
    // Best-effort: the job row above is the contract; a failed seed degrades
    // to the pre-fix opener, it must not 500 a start whose job already exists.
    try {
      await seedFirstQuestion(sql, { userId: user.id, jobId, content: recipe.firstQuestion });
    } catch (err) {
      console.error("[buzzy] first-question seed failed", { jobId, err });
    }
    await recordTelemetry(sql, { userId: user.id, jobId, event: "project_started",
      props: { starter: recipe.id, playbook: recipe.playbook } });
    setResponseStatus(event, 201);
    return {
      ok: true,
      job: { id: jobId, title: recipe.name, status: "Not started", recipe: recipe.id, template: recipe.playbook },
      firstQuestion: recipe.firstQuestion,
      checklist: recipe.checklist,
      outputContract: recipe.outputContract,
      boundary: recipe.boundary,
      ...(discoveryQuestions.length ? { discovery: discoveryQuestions } : {}),
    };
  }

  // Boundary pre-check: does a draft cross this recipe's line?
  const recipeCheck = path.match(/^\/api\/buzzy\/recipes\/([a-z0-9-]{3,48})\/boundary-check$/);
  if (method === "POST" && recipeCheck) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const recipe = getRecipe(recipeCheck[1]);
    if (!recipe) {
      setResponseStatus(event, 404);
      return { error: "That recipe doesn't exist.", code: "not_found" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const draft = typeof body.draft === "string" ? body.draft : "";
    if (!draft.trim()) {
      setResponseStatus(event, 400);
      return { error: "Give me the draft text to check.", code: "bad_request" };
    }
    const sql = await getSql();
    // BZ-J01 (#199): the reminder's domain checks are pure (draft, ownerText)
    // warnings. The ownerText may be handed in directly; otherwise it comes from
    // the answers persisted on the named job (never from the draft itself).
    let ownerText = typeof body.ownerText === "string" ? body.ownerText : "";
    const jobRef = typeof body.jobId === "string" ? body.jobId : "";
    if (!ownerText && jobRef) {
      const rows = await sql`
        SELECT data FROM buzzy_jobs WHERE id = ${jobRef} AND user_id = ${user.id} LIMIT 1
      `;
      if (rows.length) {
        // CR-47 (#601): the meeting journey's source is the notes on the job
        // plus the owner's confirmations, not only the persisted answers.
        ownerText = recipe.id === "meeting-capture"
          ? await meetingSourceText(sql, user.id, jobRef, [ownerWordsFromJobData(rows[0].data)])
          : ownerWordsFromJobData(rows[0].data);
      }
    }
    // BZ-J01/J02: each configured journey's own domain checks are pure
    // (draft, ownerText) warnings. The ownerText may be handed in directly;
    // otherwise it comes from the answers persisted on the named job (never
    // from the draft itself).
    const warnings = recipe.id === "overdue-reminder"
      ? overdueReminderChecks(draft, ownerText)
      : recipe.id === "customer-proposal"
        ? customerProposalChecks(draft, ownerText)
        : recipe.id === "team-handover"
          ? teamHandoverChecks(draft, ownerText)
          : recipe.id === "quote-comparison"
            ? quoteComparisonChecks(draft, ownerText)
            : recipe.id === "meeting-capture"
              ? meetingChecks(draft, ownerText)
              : [];
    const hits = boundaryViolations(recipe, draft);
    return {
      ok: true,
      recipe: recipe.id,
      blocked: hits.length > 0,
      violations: hits,
      warnings,
      warningCount: warnings.filter((w) => w.verdict === "warning").length,
      boundary: recipe.boundary,
      note: hits.length
        ? `This crosses the recipe's line: ${recipe.boundary} Fix those before it can be accepted.`
        : warnings.some((w) => w.verdict === "warning")
          ? `Within the recipe's boundary, with ${warnings.filter((w) => w.verdict === "warning").length} thing(s) to check before you rely on it. Nothing is blocked.`
          : `Within the recipe's boundary: ${recipe.boundary}`,
    };
  }

  // ── Telemetry (BZ-F039): success summary + plain disclosure ───────────
  // The business signal is accepted, retrievable, useful outputs — not chat
  // counts. Infrastructure uptime is deliberately absent here.
  if (method === "GET" && path === "/api/buzzy/telemetry") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const daysRaw = Number(queryValue(fullPath, "days"));
    const days = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? Math.floor(daysRaw) : 30;
    return {
      ok: true,
      success: await successSummary(sql as never, user.id, days),
      disclosure: TELEMETRY_DISCLOSURE,
      note: "Success means accepted, retrievable, useful outputs — not messages or tokens.",
    };
  }

  // ── Outbound actions (BZ-F033): preview → one-shot approval → receipt ──
  // Sending/sharing is its own gate. Approval binds to the EXACT version +
  // recipient; changing either requires a new action. Delivery reports the
  // truth — with no channel configured, nothing is sent and the receipt says so.
  if (method === "POST" && path.startsWith("/api/buzzy/documents/") && path.endsWith("/outbound")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const m = path.match(/^\/api\/buzzy\/documents\/(doc_[A-Za-z0-9_-]+)\/outbound$/);
    if (!m) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const recipient = typeof body.recipient === "string" ? body.recipient.trim().slice(0, 200) : "";
    if (!recipient || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient)) {
      setResponseStatus(event, 400);
      return { error: "Who is this going to? Give me one email address.", code: "bad_recipient" };
    }
    const kind = body.kind === "share_link" ? "share_link" : "email";
    const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
      ? body.idempotencyKey.trim().slice(0, 80)
      : `out_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    // Retry idempotent: the same key returns the same action, never a duplicate.
    const prior = await sql`
      SELECT id, status, doc_id, version, recipient, receipt FROM buzzy_outbound_actions
      WHERE user_id = ${acting.accountId} AND idempotency_key = ${idempotencyKey} LIMIT 1
    `;
    if (prior.length) {
      return { ok: true, created: false, action: prior[0] };
    }
    const docs = await sql`
      SELECT id, title, status, current_version, accepted_version FROM buzzy_documents
      WHERE id = ${m[1]} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!docs.length) {
      setResponseStatus(event, 404);
      return { error: "Document not found", code: "not_found" };
    }
    const doc = docs[0];
    const spaces = await sql<{ company_id: string | null }>`
      SELECT j.company_id FROM buzzy_documents d
      LEFT JOIN buzzy_jobs j ON j.id = d.job_id AND j.user_id = d.user_id
      WHERE d.id = ${doc.id} AND d.user_id = ${acting.accountId} LIMIT 1
    `;
    const permission = await authorize(sql as never, acting, "send_outbound", { companyId: spaces[0]?.company_id ?? null });
    if (!permission.allowed) {
      setResponseStatus(event, 403);
      return { error: permission.reason, code: "role_denied", role: acting.role, via: permission.via };
    }
    if (doc.status !== "accepted" || doc.accepted_version == null) {
      setResponseStatus(event, 409);
      return { error: "Only an accepted version can be sent or shared — accept it first.", code: "not_accepted" };
    }
    const id = `out_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await sql`
      INSERT INTO buzzy_outbound_actions (id, user_id, doc_id, version, kind, recipient, status, idempotency_key)
      VALUES (${id}, ${acting.accountId}, ${doc.id}, ${doc.accepted_version}, ${kind}, ${recipient}, 'pending', ${idempotencyKey})
    `;
    setResponseStatus(event, 201);
    return {
      ok: true,
      created: true,
      action: { id, docId: doc.id, version: doc.accepted_version, kind, recipient, status: "pending" },
      preview: {
        content: `Version ${doc.accepted_version} of "${doc.title ?? "the document"}"`,
        recipient,
        consequence: kind === "email" ? "One email leaves your account to this address." : "A read-only link to this exact version is created.",
        note: "Nothing has been sent. Approving applies to this version and this recipient only — change either and you decide again.",
      },
    };
  }

  const outboundDecide = path.match(/^\/api\/buzzy\/outbound\/(out_[A-Za-z0-9]{8,32})\/(approve|cancel)$/);
  if (method === "POST" && outboundDecide) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const rows = await sql<{ id: string; doc_id: string; version: number; kind: string; recipient: string; status: string }>`
      SELECT id, doc_id, version, kind, recipient, status FROM buzzy_outbound_actions
      WHERE id = ${outboundDecide[1]} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { error: "That action isn't on your account.", code: "not_found" };
    }
    const action = rows[0];
    // A decided action is decided: approving twice must not send twice (the cap
    // counts sends, not approvals) and must not rewrite the receipt on the row.
    if (action.status === "sent" || action.status === "cancelled") {
      setResponseStatus(event, 409);
      return {
        error: action.status === "sent"
          ? "This was already sent — the receipt on it stands."
          : "This approval was cancelled — preview the document again to send it.",
        code: "already_decided",
        status: action.status,
      };
    }
    // BZ-F034: sending is authorized by role or an explicit delegation, in the
    // acting account's scope — never merely because the caller is signed in.
    const spaces = await sql<{ company_id: string | null }>`
      SELECT j.company_id FROM buzzy_documents d
      LEFT JOIN buzzy_jobs j ON j.id = d.job_id AND j.user_id = d.user_id
      WHERE d.id = ${action.doc_id} AND d.user_id = ${acting.accountId} LIMIT 1
    `;
    const sendDecision = await authorize(sql as never, acting, "send_outbound", { companyId: spaces[0]?.company_id ?? null });
    if (!sendDecision.allowed) {
      setResponseStatus(event, 403);
      return { error: sendDecision.reason, code: "role_denied", role: acting.role, via: sendDecision.via };
    }
    if (outboundDecide[2] === "cancel") {
      await sql`UPDATE buzzy_outbound_actions SET status = 'cancelled', decided_at = now(),
                receipt = ${JSON.stringify({ result: "cancelled by owner", at: new Date().toISOString() })}::jsonb
                WHERE id = ${action.id} AND user_id = ${acting.accountId}`;
      return { ok: true, action: { ...action, status: "cancelled" } };
    }
    // Approve: re-verify the pinned version is still the accepted one — a
    // material change since preview invalidates this approval (QA-16/QA-20).
    const docs = await sql<{ title: string | null; status: string; accepted_version: number | null }>`
      SELECT title, status, accepted_version FROM buzzy_documents
      WHERE id = ${action.doc_id} AND user_id = ${acting.accountId} LIMIT 1
    `;
    if (!docs.length || docs[0].status !== "accepted" || docs[0].accepted_version !== action.version) {
      await sql`UPDATE buzzy_outbound_actions SET status = 'cancelled', decided_at = now(),
                receipt = ${JSON.stringify({ result: "invalidated: the accepted version changed since preview", at: new Date().toISOString() })}::jsonb
                WHERE id = ${action.id} AND user_id = ${acting.accountId}`;
      setResponseStatus(event, 409);
      return {
        error: "What you previewed is no longer the accepted version — review the latest and approve again.",
        code: "stale_action",
      };
    }
    // Lockdown: nothing leaves BeeZilla, so an email stays here and keeps waiting for a yes.
    if (action.kind === "email" && ((await lockdownOn(sql, user.id)) || (await lockdownOn(sql, acting.accountId)))) {
      setResponseStatus(event, 403);
      return { error: "Sending an email is off in Lockdown, so nothing was sent. It still waits for your yes: the privacy button on the Talk bar switches Lockdown off.", code: "lockdown" };
    }
    // CR-42 (#596): the decision comes from mailGate.ts — plan ceiling
    // (`PLANS[plan].mailSendsPerDay`, counted in bz_usage over a rolling 24 h) and
    // an allowlist of the person's own address plus CONFIRMED directory entries.
    // A share link is not mail and does not go through that gate.
    //
    // Delivery itself stays off until the owner switches it on
    // (BZ_MAIL_DELIVERY=1) — that is an ops decision, not a code one. When the
    // gate passes AND delivery is on, mailSender.ts delivers for real and the
    // receipt says so; every other path records exactly why nothing was sent.
    const mail = action.kind === "email"
      ? await mailGate(sql as never, { userId: acting.accountId, to: action.recipient, selfAddress: user.email ?? null })
      : null;
    let status: "blocked" | "sent" = "blocked";
    let receipt: {
      result: "not_sent" | "sent";
      code: string;
      reason: string;
      target: string;
      version: number;
      plan?: string;
      used?: number | null;
      limit?: number | null;
      transport?: string;
      messageId?: string;
      at: string;
    };
    const mailMeta = mail ? { plan: mail.plan, used: mail.used ?? null, limit: mail.limit ?? null } : {};
    if (!mail) {
      receipt = {
        result: "not_sent",
        code: "no_delivery_channel",
        reason: "no delivery channel configured for this deployment",
        target: action.recipient,
        version: action.version,
        at: new Date().toISOString(),
      };
    } else if (!mail.ok) {
      receipt = {
        result: "not_sent",
        code: String(mail.code),
        reason: mail.error ?? "the mail gate refused this send",
        target: action.recipient,
        version: action.version,
        ...mailMeta,
        at: new Date().toISOString(),
      };
    } else if (!deliveryEnabled()) {
      receipt = {
        result: "not_sent",
        code: "delivery_off",
        reason: "delivery is off on this deployment (BZ_MAIL_DELIVERY is not 1) — nothing was sent",
        target: action.recipient,
        version: action.version,
        ...mailMeta,
        at: new Date().toISOString(),
      };
    } else {
      // The gate passed and delivery is on: send for real, or record honestly.
      const body = await sql<{ content: string }>`
        SELECT content FROM buzzy_document_versions
        WHERE doc_id = ${action.doc_id} AND version = ${action.version} LIMIT 1
      `;
      const started = Date.now();
      const send = await deliverOutboundMail({
        to: action.recipient,
        subject: docs[0]?.title ? `BeeZilla: ${docs[0].title}` : "A document from BeeZilla",
        text: body[0]?.content ?? "",
      });
      if (send.ok) {
        await recordMailSent(sql as never, { userId: acting.accountId, ms: Date.now() - started });
        status = "sent";
        receipt = {
          result: "sent",
          code: "sent",
          reason: `delivered over ${send.transport}`,
          target: action.recipient,
          version: action.version,
          ...mailMeta,
          transport: send.transport,
          ...(send.messageId ? { messageId: send.messageId } : {}),
          at: new Date().toISOString(),
        };
      } else {
        receipt = {
          result: "not_sent",
          code: send.code,
          reason: send.error,
          target: action.recipient,
          version: action.version,
          ...mailMeta,
          at: new Date().toISOString(),
        };
      }
    }
    await sql`
      UPDATE buzzy_outbound_actions SET status = ${status}, decided_at = now(),
        receipt = ${JSON.stringify(receipt)}::jsonb
      WHERE id = ${action.id} AND user_id = ${acting.accountId}
    `;
    return {
      ok: true,
      action: { ...action, status },
      receipt,
      note: status === "sent"
        ? `Sent to ${action.recipient}.`
        : `Approved — but nothing was sent: ${receipt.reason}.`,
    };
  }

  if (method === "GET" && path === "/api/buzzy/outbound") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const acting = await resolveActingAccount(sql as never, user.id, user.email ?? null, requestedTeamAccount(event, user.id));
    const rows = await sql`
      SELECT id, doc_id, version, kind, recipient, status, receipt, created_at, decided_at
      FROM buzzy_outbound_actions WHERE user_id = ${acting.accountId}
      ORDER BY created_at DESC LIMIT 100
    `;
    return { actions: rows };
  }

  // ── Contacts directory (BZ-F030) — proposed until the owner accepts; ────
  // a name match NEVER merges entities — duplicates are flagged, not fused.
  if (method === "GET" && path === "/api/buzzy/contacts") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      SELECT id, company_id, kind, name, role, contact, status, source_label, created_at, updated_at
      FROM buzzy_contacts WHERE user_id = ${user.id}
      ORDER BY updated_at DESC LIMIT 200
    `;
    return { contacts: rows };
  }

  if (method === "POST" && path === "/api/buzzy/contacts") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ").slice(0, 120) : "";
    if (!name) {
      setResponseStatus(event, 400);
      return { error: "Type the person's or business's name.", code: "bad_request" };
    }
    const kind = body.kind === "customer" || body.kind === "supplier" ? body.kind : "person";
    const role = typeof body.role === "string" ? body.role.trim().slice(0, 120) : null;
    const contactIn = body.contact && typeof body.contact === "object" && !Array.isArray(body.contact)
      ? body.contact as Record<string, unknown>
      : {};
    const contact: Record<string, string> = {};
    for (const k of ["email", "phone"]) {
      if (typeof contactIn[k] === "string" && contactIn[k].trim()) contact[k] = String(contactIn[k]).trim().slice(0, 200);
    }
    const companyId = typeof body.companyId === "string" && isCompanyId(body.companyId) ? body.companyId : null;
    const sql = await getSql();
    if (companyId) {
      const owned = await sql`SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}`;
      if (!owned.length) {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
    }
    // Disambiguation: same-name EXISTING contacts are surfaced so the owner
    // can tell apart "Acme (the supplier)" from "Acme (the customer)" — the
    // new record is still created as its own entity, never merged (QA-14).
    const dupes = await sql<{ id: string; kind: string; role: string | null }>`
      SELECT id, kind, role FROM buzzy_contacts
      WHERE user_id = ${user.id} AND lower(name) = lower(${name}) AND status <> 'dropped'
      LIMIT 5
    `;
    const id = `ct_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await sql`
      INSERT INTO buzzy_contacts (id, user_id, company_id, kind, name, role, contact, status, source_label)
      VALUES (${id}, ${user.id}, ${companyId}, ${kind}, ${name}, ${role},
              ${JSON.stringify(contact)}::jsonb, 'proposed',
              ${typeof body.source === "string" ? body.source.slice(0, 120) : "added by you"})
    `;
    setResponseStatus(event, 201);
    return {
      ok: true,
      contact: { id, kind, name, role, contact, status: "proposed", companyId },
      ...(dupes.length ? { possibleDuplicates: dupes } : {}),
    };
  }

  const contactConfirm = path.match(/^\/api\/buzzy\/contacts\/(ct_[a-z0-9]{8,32})\/confirm$/);
  if (method === "POST" && contactConfirm) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const rows = await sql`
      UPDATE buzzy_contacts SET status = 'confirmed', updated_at = now()
      WHERE id = ${contactConfirm[1]} AND user_id = ${user.id} AND status = 'proposed'
      RETURNING id, kind, name, status
    `;
    if (!rows.length) {
      setResponseStatus(event, 404);
      return { error: "Contact not found (or already confirmed).", code: "not_found" };
    }
    return { ok: true, contact: rows[0] };
  }

  if (method === "DELETE" && path.startsWith("/api/buzzy/contacts/")) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    await sql`DELETE FROM buzzy_contacts WHERE id = ${path.slice("/api/buzzy/contacts/".length)} AND user_id = ${user.id}`;
    return { ok: true };
  }

  // ── GET /api/buzzy/today — the truthful attention list (BZ-F026) ──────
  // Three honest buckets, assembled from real state only — never an
  // AI-generated feed, never a card moved by timer: needs your decision
  // (draft waiting on you), ready for your review (documents in 'ready'),
  // and due/overdue work (explicit due dates the owner set).
  if (method === "GET" && path === "/api/buzzy/today") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const needsDecision = await sql`
      SELECT id, title, status, updated_at FROM buzzy_jobs
      WHERE user_id = ${user.id}
        AND data->>'draft' IS NOT NULL
        AND data->>'approved' IS DISTINCT FROM 'true'
        AND status IS DISTINCT FROM 'Archived'
        AND status IS DISTINCT FROM 'Cancelled'
      ORDER BY updated_at DESC LIMIT 20
    `;
    const readyDocs = await sql`
      SELECT d.id, d.title, d.current_version, d.updated_at FROM buzzy_documents d
      WHERE d.user_id = ${user.id} AND d.status = 'ready'
      ORDER BY d.updated_at DESC LIMIT 20
    `;
    const dueJobs = await sql`
      SELECT id, title, status, data->>'due_date' AS due_date, updated_at FROM buzzy_jobs
      WHERE user_id = ${user.id}
        AND data->>'due_date' IS NOT NULL
        AND status IS DISTINCT FROM 'Archived'
        AND status IS DISTINCT FROM 'Cancelled'
        AND status IS DISTINCT FROM 'Done'
      ORDER BY (data->>'due_date') ASC LIMIT 30
    `;
    const now = Date.now();
    const due = dueJobs.map((j) => ({
      id: j.id,
      title: j.title,
      status: j.status,
      dueDate: j.due_date,
      overdue: j.due_date ? Date.parse(String(j.due_date)) < now : false,
      updatedAt: j.updated_at,
    }));
    return {
      needsDecision: needsDecision.map((j) => ({ id: j.id, title: j.title, status: j.status, updatedAt: j.updated_at, href: `/buzzy/talk?job=${j.id}` })),
      readyForReview: readyDocs.map((d) => ({ id: d.id, title: d.title, currentVersion: d.current_version, updatedAt: d.updated_at })),
      due: due.map((j) => ({ ...j, href: `/buzzy/talk?job=${j.id}` })),
      note: "Everything here is real state — drafts waiting on you, documents ready for review, and due dates you set. Nothing is generated to fill the page.",
    };
  }

  // ── GET /api/buzzy/sessions/:id/log — a session's real log ───────────
  // The transcript answers "what was said". This answers "what happened": each
  // turn's stages, tool calls, artifacts and wall clock, in order.
  if (method === "GET" && /^\/api\/buzzy\/sessions\/[^/]+\/log$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) { setResponseStatus(event, 401); return { error: "Sign in required", code: "signed_out" }; }
    const sessionId = path.split("/")[4]!;
    const sql = await getSql();
    const owned = await sql`SELECT id, title, job_id FROM buzzy_sessions WHERE id = ${sessionId} AND user_id = ${user.id}`;
    if (!owned.length) { setResponseStatus(event, 404); return { error: "No such session", code: "not_found" }; }
    const turns = await sql`
      SELECT surface, model, latency_ms, stages, tools, artifacts, error, created_at
      FROM buzzy_turn_log WHERE user_id = ${user.id} AND session_id = ${sessionId}
      ORDER BY created_at ASC LIMIT 200`;
    const messages = await sql`
      SELECT role, content, created_at FROM buzzy_chat_messages
      WHERE user_id = ${user.id} AND session_id = ${sessionId} ORDER BY created_at ASC LIMIT 200`;
    return { ok: true, session: owned[0], turns, messages };
  }

  // ── GET /api/buzzy/projects/:id — one project, its deliverables, its log ──
  if (method === "GET" && /^\/api\/buzzy\/projects\/[^/]+$/.test(path)) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) { setResponseStatus(event, 401); return { error: "Sign in required", code: "signed_out" }; }
    const jobId = decodeURIComponent(path.split("/")[4]!);
    const sql = await getSql();
    const rows = await sql`
      SELECT id, title, status, data, created_at, updated_at FROM buzzy_jobs
      WHERE id = ${jobId} AND user_id = ${user.id} LIMIT 1`;
    if (!rows.length) { setResponseStatus(event, 404); return { error: "No such project", code: "not_found" }; }
    const job = rows[0] as { id: string; title: string; status: string | null; data: Record<string, unknown> };
    const assets = await sql`
      SELECT id, filename, content_type, bytes, created_at FROM buzzy_assets
      WHERE user_id = ${user.id} AND (job_id = ${jobId}
        OR (content_type LIKE 'image/%' AND id::text = ANY(${projectImageAssetIds(job.data ?? {})}::text[])))
      ORDER BY created_at ASC`;
    const artifacts = (job.data?.artifact ?? null) as unknown;
    const session = await sql`
      SELECT id, title FROM buzzy_sessions WHERE user_id = ${user.id} AND job_id = ${jobId}
      ORDER BY updated_at DESC LIMIT 1`;
    const turns = session.length
      ? await sql`
          SELECT surface, model, latency_ms, stages, tools, artifacts, created_at FROM buzzy_turn_log
          WHERE user_id = ${user.id} AND session_id = ${session[0]!.id} ORDER BY created_at ASC LIMIT 200`
      : [];
    const messages = session.length
      ? await sql`
          SELECT role, content, created_at FROM buzzy_chat_messages
          WHERE user_id = ${user.id} AND session_id = ${session[0]!.id} ORDER BY created_at ASC LIMIT 200`
      : [];
    // Status is derived, never asserted by a chat reply: a project is as ready as
    // the files it actually holds.
    const deliverables = [
      ...(Array.isArray(artifacts) ? artifacts : artifacts ? [artifacts] : []),
      ...assets.map((a: Record<string, unknown>) => ({
        // An image is a first-class deliverable, not a stray file: the project page
        // renders players and previews off this label.
        kind: String(a.content_type ?? "").startsWith("audio/")
          ? "audio"
          : String(a.content_type ?? "").startsWith("image/")
            ? "image"
            : "file",
        id: String(a.id),
        url: `/api/buzzy/assets/${a.id}`,
        name: a.filename,
        bytes: a.bytes,
        type: a.content_type,
      })),
    ];
    // A project is a pair: what went in, what came out. Inputs are listed next to the
    // deliverables so a board or a brief cannot be separated from the thing it made.
    const data = (job.data ?? {}) as Record<string, unknown>;
    const recorded = Array.isArray(data.sources) ? (data.sources as Record<string, unknown>[]) : [];
    const inputs: Record<string, unknown>[] = [...recorded];
    if (data.board && !recorded.some((r) => r.kind === "board")) {
      const b = data.board as { strokes?: unknown[]; images?: unknown[] };
      inputs.push({
        kind: "board",
        label: `Sketch board — ${(b.strokes ?? []).length} marks, ${(b.images ?? []).length} images`,
        url: `/buzzy/sketch?job=${job.id}`,
      });
    }
    if (data.music && !recorded.some((r) => r.kind === "brief")) {
      inputs.push({ kind: "brief", label: "Music brief, lyrics and instruments", url: `/buzzy/studio?job=${job.id}` });
    }
    // A reference image is an INPUT. It is stored as an asset so it can be shown and
    // re-used, but listing it as a deliverable would let the project claim two outputs
    // when it produced one.
    const sourceIds = new Set(
      inputs.filter((i) => i.kind === "reference").map((i) => String(i.url ?? "").split("/").pop() || ""),
    );
    const outputs = deliverables.filter((d) => !(d.kind === "image" && sourceIds.has(String(d.id))));
    const status = outputs.length ? "Deliverable ready" : messages.length || inputs.length ? "In progress" : "Empty";
    return {
      ok: true, project: { ...job, status }, deliverables: outputs, sources: inputs,
      session: session[0] ?? null, turns, messages,
    };
  }

  // ── GET /api/buzzy/sessions — list the user's Talk sessions ──────────
  if (method === "GET" && path === "/api/buzzy/sessions") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const companyFilter = queryValue(fullPath, "companyId");
    if (companyFilter) {
      if (!isCompanyId(companyFilter)) {
        setResponseStatus(event, 400);
        return { error: "Unknown company.", code: "bad_company" };
      }
      const owned = await sql`
        SELECT id FROM buzzy_companies WHERE id = ${companyFilter} AND user_id = ${user.id}
      `;
      if (!owned.length) {
        setResponseStatus(event, 404);
        return { error: "Company not found", code: "not_found" };
      }
    }
    const agentFilter = queryValue(fullPath, "agent");
    if (agentFilter && !AGENT_PARAM.test(agentFilter)) {
      setResponseStatus(event, 400);
      return { error: "Unknown agent.", code: "bad_agent" };
    }
    const rows = await listSessions(sql, { userId: user.id, companyId: companyFilter || null, agent: agentFilter || null });
    // The bots that spoke to each other in each conversation (agentTalk.ts): a list shows their
    // faces, the conversation's own bot first (owner, 2026-11-30: "you will see in the session…
    // the two faces"). Only conversations where one bot asked another have it.
    const talkers = await talkersIn(sql, user.id, rows.map((r) => String(r.id)));
    return {
      sessions: rows.map((r) => ({
        id: r.id,
        jobId: r.job_id,
        title: r.title,
        summary: r.summary,
        companyId: typeof r.company_id === "string" ? r.company_id : null,
        // The Zilla agent this conversation is with (null: BeeZilla's own).
        agentId: typeof r.agent_id === "string" ? r.agent_id : null,
        // Who spoke to whom in it, own bot first, when bots talked; absent otherwise.
        faces: facesFor(
          typeof r.agent_id === "string" ? { id: r.agent_id, name: "" } : BEEZILLA,
          talkers.get(String(r.id)),
        ),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        messageCount: Number(r.message_count),
        // First thing the owner said — the row always carries text even before
        // the summariser has run.
        preview: typeof r.preview === "string" ? r.preview : null,
        // Pinned, category and emoji, and whether a person named it (the summariser leaves those alone).
        ...pinFields(r),
      })),
      categories: publicCategories(),
    };
  }

  // ── POST /api/buzzy/sessions — create a session ──────────────────────
  if (method === "POST" && path === "/api/buzzy/sessions") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* empty body ok */ }
    const jobId = typeof body.jobId === "string" && body.jobId ? body.jobId : null;
    // Honor a requested title; fall back to the DB default only when none given.
    const title = typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 120)
      : "New session";
    // A title given here comes from the app (the whiteboard's "Chat about …"), not from a person,
    // so it still follows the topic (title_custom stays false). Only a rename keeps a name for good.
    let companyId: string | null = null;
    if (typeof body.companyId === "string" && body.companyId) {
      if (!isCompanyId(body.companyId)) {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
      companyId = body.companyId;
    }
    const id = `sess_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const sql = await getSql();
    // A conversation with one of the person's Zilla agents carries its id (agents.ts):
    // only the person's own agents, so a conversation can't be tagged with someone else's.
    let agentId: string | null = null;
    if (typeof body.agentId === "string" && body.agentId) {
      if (!(await ownsAgent(sql, user.id, body.agentId))) {
        setResponseStatus(event, 400);
        return { error: "That agent isn't on your account.", code: "bad_agent" };
      }
      agentId = body.agentId;
    }
    // Resume, don't multiply. Every POST used to mint a new session, and a new
    // session mints its own job: one lullaby request left 56 identical work items
    // in the list. An open thread for this account (same company scope, touched in
    // the last 12 hours) IS the thread the next turn belongs to. `fresh: true`
    // is the explicit opt-out, which is what the New chat button sends.
    if (body.fresh !== true) {
      // An agent's conversations and BeeZilla's own never stand in for each other.
      const recent = companyId
        ? await sql<{ id: string; job_id: string | null; title: string; company_id: string | null }>`
            SELECT id, job_id, title, company_id FROM buzzy_sessions
            WHERE user_id = ${user.id} AND company_id = ${companyId}
              AND agent_id IS NOT DISTINCT FROM ${agentId}
              AND updated_at > now() - interval '12 hours'
            ORDER BY updated_at DESC LIMIT 1
          `
        : await sql<{ id: string; job_id: string | null; title: string; company_id: string | null }>`
            SELECT id, job_id, title, company_id FROM buzzy_sessions
            WHERE user_id = ${user.id} AND company_id IS NULL
              AND agent_id IS NOT DISTINCT FROM ${agentId}
              AND updated_at > now() - interval '12 hours'
            ORDER BY updated_at DESC LIMIT 1
          `;
      if (recent.length) {
        return { ok: true, resumed: true, session: { id: recent[0]!.id, jobId: recent[0]!.job_id, title: recent[0]!.title, companyId: recent[0]!.company_id, agentId } };
      }
    }
    if (companyId) {
      const owned = await sql`
        SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}
      `;
      if (!owned.length) {
        setResponseStatus(event, 400);
        return { error: "That company isn't on your account.", code: "bad_company" };
      }
    }
    const rows = await sql`
      INSERT INTO buzzy_sessions (id, user_id, job_id, title, company_id, agent_id)
      VALUES (${id}, ${user.id}, ${jobId}, ${title}, ${companyId}, ${agentId})
      RETURNING id, job_id, title, summary, company_id, agent_id, created_at, updated_at
    `;
    const s = rows[0];
    setResponseStatus(event, 201);
    return {
      session: {
        id: s.id, jobId: s.job_id, title: s.title, summary: s.summary,
        companyId: typeof s.company_id === "string" ? s.company_id : null,
        agentId: typeof s.agent_id === "string" ? s.agent_id : null,
        createdAt: s.created_at, updatedAt: s.updated_at, messageCount: 0,
      },
    };
  }

  // ── PATCH /api/buzzy/sessions/:id — rename (ownership enforced) ──────
  const renameMatch = path.match(/^\/api\/buzzy\/sessions\/([A-Za-z0-9_-]+)$/);
  if (method === "PATCH" && renameMatch) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 200) : "";
    const pinned = typeof body.pinned === "boolean" ? body.pinned : undefined;
    // A title of only spaces is refused, even beside a pin: dropping it quietly would report a
    // rename that never happened.
    if (typeof body.title === "string" && !title) {
      setResponseStatus(event, 400);
      return { error: "title is empty", code: "bad_request" };
    }
    if (!title && pinned === undefined) {
      setResponseStatus(event, 400);
      return { error: "title or pinned is required", code: "bad_request" };
    }
    const sql = await getSql();
    const s = await patchSession(sql, { id: renameMatch[1]!, userId: user.id, title: title || undefined, pinned });
    if (!s) {
      setResponseStatus(event, 404);
      return { error: "session not found", code: "not_found" };
    }
    return {
      session: {
        id: s.id, jobId: s.job_id, title: s.title, summary: s.summary,
        createdAt: s.created_at, updatedAt: s.updated_at,
        ...pinFields(s),
      },
    };
  }

  // ── DELETE /api/buzzy/sessions/:id — delete a conversation (ownership enforced) ──────
  // The conversation and everything that only exists inside it go; the job, its
  // documents, papers, video books and the usage ledger survive (deleteSession).
  // The receipt counts the rows removed, per table, like account deletion does.
  const deleteMatch = path.match(/^\/api\/buzzy\/sessions\/([A-Za-z0-9_-]+)$/);
  if (method === "DELETE" && deleteMatch) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const deleted = await deleteSession(sql, { id: deleteMatch[1]!, userId: user.id });
    if (!deleted) {
      setResponseStatus(event, 404);
      return { error: "session not found", code: "not_found" };
    }
    return { ok: true, deleted };
  }

  // ── POST /api/buzzy/sessions/:id/summary — one-line conversation label ──
  // Same summariser the Recent work list uses, so the row text and the stored
  // summary can never disagree. Used to backfill older conversations.
  const summaryMatch = path.match(/^\/api\/buzzy\/sessions\/([A-Za-z0-9_-]+)\/summary$/);
  if (method === "POST" && summaryMatch) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const owned = await sql`
      SELECT id FROM buzzy_sessions WHERE id = ${summaryMatch[1]} AND user_id = ${user.id}
    `;
    if (!owned.length) {
      setResponseStatus(event, 404);
      return { error: "session not found", code: "not_found" };
    }
    const summary = await summarizeSessionNow(sql, summaryMatch[1], user.id);
    return { summary, note: summary ? undefined : "No messages to summarize yet." };
  }

  // ── GET /api/buzzy/papers — the paper THIS conversation is working from ──
  // A paper belongs to a job; a landing with no job has no sheet. See
  // paperForConversation() — this used to answer "the newest open paper on the
  // company", which put a six-week-old tax letter on a blank Talk page (CR-14).
  if (method === "GET" && path === "/api/buzzy/papers") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const companyId = queryValue(fullPath, "companyId");
    if (!companyId || !isCompanyId(companyId)) {
      setResponseStatus(event, 400);
      return { error: "Pick the company this paper belongs to first.", code: "bad_company" };
    }
    const sql = await getSql();
    const owned = await sql`
      SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}
    `;
    if (!owned.length) {
      setResponseStatus(event, 404);
      return { error: "Company not found", code: "not_found" };
    }
    const jobId = queryValue(fullPath, "jobId");
    const paper = await paperForConversation(sql, user.id, companyId, jobId);
    return { paper };
  }

  // ── POST /api/buzzy/papers — read a paper; lines stay proposed ──────
  if (method === "POST" && path === "/api/buzzy/papers") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const companyId = typeof body.companyId === "string" ? body.companyId : "";
    const jobId = typeof body.jobId === "string" && body.jobId.trim() ? body.jobId.trim().slice(0, 120) : null;
    const sessionId = typeof body.sessionId === "string" && body.sessionId.trim()
      ? body.sessionId.trim().slice(0, 80)
      : null;
    const filename = cleanFilename(body.filename);
    const text = typeof body.text === "string" ? body.text.slice(0, 80000) : "";
    const requested = body.fileKind;
    // BZ-F007: supported types are restricted EXPLICITLY. An unsupported type
    // gets a useful next action, never a silent paste-fallback or an empty
    // analysis (QA-11).
    const SUPPORTED_FILE_KINDS = new Set(["text", "pdf", "photo", "paste"]);
    if (typeof requested === "string" && requested && !SUPPORTED_FILE_KINDS.has(requested)) {
      setResponseStatus(event, 400);
      return {
        error: `That file type (${requested.slice(0, 24)}) isn't supported yet. Paste the text, or drop a PDF or a photo instead.`,
        code: "unsupported_type",
        supported: [...SUPPORTED_FILE_KINDS],
      };
    }
    const fileKind = requested === "text" || requested === "pdf" || requested === "photo" || requested === "paste"
      ? requested
      : "paste";
    let pdfBytes: Uint8Array | null = null;
    if (fileKind === "pdf") {
      const raw = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
      if (!raw || raw.length > 2_100_000) {
        setResponseStatus(event, 400);
        return { error: "That PDF didn't come through. Paste the letter instead.", code: "bad_request" };
      }
      const buf = Buffer.from(raw, "base64");
      if (!buf.length || buf.length > 1_500_000) {
        setResponseStatus(event, 400);
        return { error: "That file is too large. Paste the letter instead.", code: "bad_request" };
      }
      pdfBytes = buf;
    } else if (fileKind !== "photo" && !text.trim()) {
      setResponseStatus(event, 400);
      return { error: "Paste the letter or drop the file first.", code: "bad_request" };
    }
    const sql = await getSql();
    const saved = await savePaper(sql, user.id, {
      companyId,
      jobId,
      sessionId,
      filename,
      text: fileKind === "photo" ? "" : text,
      fileKind,
      pdfBytes,
    });
    if (!saved.ok) {
      setResponseStatus(event, saved.status);
      return { error: saved.error, code: saved.code };
    }
    return { ok: true, paper: saved.paper, reply: saved.paper.reply };
  }

  // ── DELETE /api/buzzy/papers/:id — take the paper off the landing ──────
  // The X on the paper panel (CR-14). Confirmed lines stay: they are company
  // facts, and closing the sheet must not delete a line the owner accepted.
  const paperDelete = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})$/);
  if (method === "DELETE" && paperDelete) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const gone = await deletePaper(sql, user.id, paperDelete[1]);
    if (!gone.ok) {
      setResponseStatus(event, gone.status);
      return { error: gone.error, code: gone.code };
    }
    return { ok: true };
  }

  // ── POST /api/buzzy/papers/:id/lines — confirm or correct one line ──
  const paperLine = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/lines$/);
  if (method === "POST" && paperLine) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* handled below */ }
    const lineId = typeof body.lineId === "string" ? body.lineId : "";
    const action = body.action === "confirm" || body.action === "edit" || body.action === "drop"
      ? body.action
      : "";
    if (!action) {
      setResponseStatus(event, 400);
      return { error: "Choose confirm, change, or drop for that line.", code: "bad_request" };
    }
    const sql = await getSql();
    const updated = await updatePaperLine(
      sql,
      user.id,
      paperLine[1],
      lineId,
      action,
      typeof body.value === "string" ? body.value : null,
    );
    if (!updated.ok) {
      setResponseStatus(event, updated.status);
      return { error: updated.error, code: updated.code };
    }
    return { ok: true, paper: updated.paper };
  }

  // ── GET /api/buzzy/papers/:id/check — the inbound check (CR-21) ────────
  // The lines the owner CONFIRMED, each with the place it came from, what is
  // still unconfirmed, and up to three questions — plus (CR-23) exact stored
  // clause quotes picked by the server, never by the model. A quote is what the
  // page says, never a confirmed line. It writes nothing — calling it twice
  // leaves the account byte-identical. A locked PDF has no row at all (savePaper
  // refuses it before the INSERT), so it is a 404 here like any other paper that
  // is not on this account.
  const paperCheck = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/check$/);
  if (method === "GET" && paperCheck) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const checked = await inboundCheck(sql, user.id, paperCheck[1]);
    if (!checked.ok) {
      // no_confirmed_fact is a 200 on purpose: the paper is theirs and the answer
      // is the sentence ("nothing is confirmed yet"), not a failed request. The
      // body still says ok:false so no caller reads it as a report.
      setResponseStatus(event, checked.status);
      return { ok: false, error: checked.error, code: checked.code };
    }
    return { ok: true, check: checked.check };
  }

  // ── GET /api/buzzy/papers/:id/quote-check — CR-25, the other side's page ──
  // The quote the person pasted or uploaded for this job, read ONCE, owner-scoped.
  // The answer is one short note: the one-sided or vague clauses quoted from the
  // page with their line, one plain sentence on why each matters, and the one
  // thing to ask for. No legal opinion, no price opinion, no rewrite, and no
  // write: calling it twice leaves the account byte-identical. A paper with no
  // readable words is a 200 with ok:false (code no_text), not a crash and not a
  // note that pretends to have read it.
  const paperQuoteCheck = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/quote-check$/);
  if (method === "GET" && paperQuoteCheck) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const checked = await readQuoteCheck(sql, user.id, paperQuoteCheck[1]);
    if (!checked.ok) {
      setResponseStatus(event, checked.status);
      return { ok: false, error: checked.error, code: checked.code };
    }
    return { ok: true, check: checked.check };
  }

  // ── GET /api/buzzy/papers/:id/changes — CR-26, the revision check ─────────
  // The page asked for, compared with the version just before it on the same
  // job. The unit is the sentence: a PDF re-wrap changes line breaks but not
  // sentences, so this reports what the page actually changed, not how it was
  // typeset. Each change is an exact stored sentence (a page.slice at its
  // offset), material changes first, at most twelve. It gives no verdict, does
  // no arithmetic and writes nothing — two GETs leave the account byte-identical.
  // A page with no earlier version is a 200 with ok:false (code no_previous): it
  // never diffs against nothing.
  const paperChanges = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/changes$/);
  if (method === "GET" && paperChanges) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const compared = await readPaperChanges(sql, user.id, paperChanges[1]);
    if (!compared.ok) {
      setResponseStatus(event, compared.status);
      return { ok: false, error: compared.error, code: compared.code };
    }
    return { ok: true, change: compared.change };
  }

  // ── GET /api/buzzy/papers/:id/time-check — CR-27, the clock check ────────
  // The dates the page itself states: offer expiry, start, notice, payment due,
  // defects, acceptance window. Each finding is the stored line verbatim (an
  // exact page.slice at its offset) with the date the module read and how that
  // date sits against today. `expired` is a comparison, not a verdict; a stated
  // duration with no anchor date on the page is needs_a_date, never a guess.
  // It writes nothing — two GETs leave the account byte-identical. A page with
  // no clock language is a 200 with ok:false (code no_dates), never an empty
  // all-clear.
  const paperTimeCheck = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/time-check$/);
  if (method === "GET" && paperTimeCheck) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const timed = await readTimeCheck(sql, user.id, paperTimeCheck[1]);
    if (!timed.ok) {
      setResponseStatus(event, timed.status);
      return { ok: false, error: timed.error, code: timed.code };
    }
    return { ok: true, check: timed.check };
  }

  // ── GET /api/buzzy/papers/:id/parties — CR-28, who's named ───────────────
  // The names and roles the page itself prints next to field labels: From, To,
  // Bill to, Client, Prepared for, attention/FAO, Between clauses and signature
  // blocks. Each entry is the stored line verbatim (an exact page.slice at its
  // offset); a labelled line with no name after it is a gap, never a name. It
  // reports what the page prints and nothing about who is bound or who may sign.
  // It writes nothing — two GETs leave the account byte-identical. A page with no
  // field label at all is a 200 with ok:false (code no_parties), never an empty
  // all-clear.
  const paperParties = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/parties$/);
  if (method === "GET" && paperParties) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const read = await readPaperParties(sql, user.id, paperParties[1]);
    if (!read.ok) {
      setResponseStatus(event, read.status);
      return { ok: false, error: read.error, code: read.code };
    }
    return { ok: true, parties: read.parties };
  }

  // ── GET /api/buzzy/papers/:id/money — CR-29, the money figures ───────────
  // Every labelled money line the page itself prints: subtotal, tax, discount,
  // deposit, delivery and total together, in page order. Each entry is the
  // stored line verbatim (an exact page.slice at its offset) with the label and
  // amount exactly as printed; a labelled line with no amount after it is a gap,
  // never a zero. It performs no arithmetic and says nothing about what is owed.
  // It writes nothing — two GETs leave the account byte-identical. A page with no
  // money label at all is a 200 with ok:false (code no_money), never an empty
  // all-clear; a page with no readable words is a 200 no_text.
  const paperMoney = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/money$/);
  if (method === "GET" && paperMoney) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const read = await readPaperMoney(sql, user.id, paperMoney[1]);
    if (!read.ok) {
      setResponseStatus(event, read.status);
      return { ok: false, error: read.error, code: read.code };
    }
    return { ok: true, money: read.money };
  }

  // ── POST /api/buzzy/papers/:id/check/cards — the tap (CR-21) ──────────
  // The one write: the obligation and question cards go onto the Talk job's
  // job.data.board. Not ensureExecutionBoard — no mission, no spend, no Honey
  // Drops, no plan. A board that is not the four Talk columns (a Sketch canvas)
  // is refused by name and left untouched; a job with no board gets the four
  // empty columns first. Upsert is by the deterministic inbound:… ids, so a
  // second POST writes nothing and a card the owner moved stays where they put it.
  const paperCheckCards = path.match(/^\/api\/buzzy\/papers\/(pp_[a-z0-9]{8,32})\/check\/cards$/);
  if (method === "POST" && paperCheckCards) {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    const sql = await getSql();
    const tapped = await inboundWriteCards(sql, user.id, paperCheckCards[1]);
    if (!tapped.ok) {
      setResponseStatus(event, tapped.status);
      return { ok: false, error: tapped.error, code: tapped.code };
    }
    return {
      ok: true,
      paperId: tapped.paperId,
      jobId: tapped.jobId,
      wrote: tapped.written,
      kept: tapped.kept,
      createdBoard: tapped.createdBoard,
      cards: tapped.cards,
      board: tapped.board,
    };
  }

  // ── POST /api/buzzy/review — the SEPARATE risk-aware check (BZ-F014) ────
  // Independent of the writing turn: contract-matched checks with tool
  // evidence (the calculator recomputes stated totals). A warning is named
  // plainly — never smoothed into "looks fine" (QA-11).
  if (method === "POST" && path === "/api/buzzy/review") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch { /* handled below */ }
    let text = typeof body.draft === "string" ? body.draft.slice(0, 40000) : "";
    // Or review a stored document version (server-fetched, ownership-scoped).
    if (!text && typeof body.documentId === "string" && body.documentId) {
      const sql = await getSql();
      const vrows = await sql<{ content: string }>`
        SELECT v.content FROM buzzy_document_versions v
        JOIN buzzy_documents d ON d.id = v.doc_id
        WHERE v.doc_id = ${body.documentId.slice(0, 120)} AND d.user_id = ${user.id}
          AND v.version = d.current_version LIMIT 1
      `;
      if (!vrows.length) {
        setResponseStatus(event, 404);
        return { error: "Document not found", code: "not_found" };
      }
      text = String(vrows[0].content ?? "");
    }
    if (!text.trim()) {
      setResponseStatus(event, 400);
      return { error: "Give me the draft (or a document) to check.", code: "bad_request" };
    }
    const checks = reviewSeparately(text);
    const warnings = checks.filter((c: ReviewCheck) => c.verdict === "warning");
    return {
      ok: true,
      independent: true,
      note: "This is a separate check — the draft did not grade itself. Arithmetic was recomputed by the calculator, not the writer.",
      checks,
      hasWarnings: warnings.length > 0,
      blocksReady: warnings.length > 0,
    };
  }

  // ── POST /api/buzzy/money-check — compare; do not approve or send ──
  if (method === "POST" && path === "/api/buzzy/money-check") {
    const user = await getSessionUserFromHeaders(headersFromEvent(event));
    if (!user) {
      setResponseStatus(event, 401);
      return { error: "Sign in required", code: "signed_out" };
    }
    let body: Record<string, unknown> = {};
    try {
      const parsed = await event.req.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch { /* the check still runs on an empty draft */ }
    const draft = typeof body.draft === "string" ? body.draft.slice(0, 20000) : "";
    const brief = asMoneyBrief(body.brief);
    let facts: MoneyFact[] = [];
    let kind = "";
    const companyId = typeof body.companyId === "string" ? body.companyId : "";
    if (companyId) {
      if (!isCompanyId(companyId)) {
        setResponseStatus(event, 400);
        return { error: "Pick the company this draft belongs to first.", code: "bad_company" };
      }
      const sql = await getSql();
      const owned = await sql`
        SELECT id FROM buzzy_companies WHERE id = ${companyId} AND user_id = ${user.id}
      `;
      if (!owned.length) {
        setResponseStatus(event, 404);
        return { error: "Company not found", code: "not_found" };
      }
      const jobRaw = typeof body.jobId === "string" ? body.jobId.trim().slice(0, 120) : "";
      const paper = await latestPaper(sql, user.id, companyId, jobRaw || null);
      if (paper) {
        kind = paper.kind;
        facts = paper.facts.map((f) => ({
          key: f.key,
          label: f.label,
          value: f.value,
          status: f.status,
          place: f.place,
          source: f.source,
        }));
      }
    }
    const check = checkMoney({
      draft,
      facts,
      brief,
      kind,
      // C-04 (room 15576, door c): pass the caller's owner-typed words through
      // so their amounts count as supplied. The page never calls this route
      // (it runs the shared check in-process); a future caller that supplies
      // owner words gets the same behaviour as the page.
      ownerWords: typeof body.ownerWords === "string" ? body.ownerWords.slice(0, 40000) : "",
    });
    return {
      ok: true,
      items: check.items,
      blocksApproval: check.blocksApproval,
      draft: check.draft,
    };
  }

  // BZ-P04 review finding: an unmatched /api/buzzy route is a 404, not an
  // unhandled 500. A typo must read as "wrong path", never as "server broke".
  setResponseStatus(event, 404);
  return { ok: false, error: "That API path doesn't exist.", code: "not_found", path };
});
