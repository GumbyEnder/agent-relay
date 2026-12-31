/**
 * Buzzy LLM harness — lightweight OpenAI-compatible chat completions.
 *
 * Reads BZ_CHAT_BASE_URL / BZ_CHAT_KEY / BZ_CHAT_MODEL from env.
 * Defaults to the Nous Inference API. Whether that is "cloud" or "local" is a
 * deployment fact, not an assumption: `local` and `provider` are derived from
 * BZ_CHAT_BASE_URL (see CATALOG_IS_LOCAL), so pointing it at localhost makes the
 * catalog genuinely local instead of merely claiming to be.
 *
 * BZ_CHAT_MODELS is a JSON array of { label, model } objects.
 * If unset, defaults to a single "Marvin" entry.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { recordModelCall } from "./usageLedger";
import { turnSignal } from "./turnCancellation";
import { traceModel, type TraceSpan } from "./boardTrace";

const env = (key: string): string => {
  const v = process.env[key]?.trim();
  return v ?? "";
};

const BASE_URL = env("BZ_CHAT_BASE_URL") || "https://inference-api.nousresearch.com/v1";
const API_KEY = env("BZ_CHAT_KEY");
const DEFAULT_MODEL = env("BZ_CHAT_MODEL") || "z-ai/glm-5.3-flash";

/**
 * The person's own AI key (owner, 2026-11-18: "Even on the cloud mode, I need to be
 * able to put in my own API key"). A turn that runs inside withLlmOverride() sends
 * every completion to THEIR OpenAI-compatible endpoint with THEIR key and model,
 * instead of the deployment's. Scoped per request with AsyncLocalStorage, so two
 * people's turns running at once can never borrow each other's key.
 */
export interface LlmOverride {
  baseUrl: string;
  apiKey: string;
  /** Their model id. When set it replaces the catalog model for the whole turn. */
  model?: string | null;
}
const overrideStore = new AsyncLocalStorage<LlmOverride>();

/** Run fn with every completion inside it sent to the person's own endpoint. */
export function withLlmOverride<T>(o: LlmOverride | null | undefined, fn: () => Promise<T>): Promise<T> {
  return o && o.baseUrl && o.apiKey ? overrideStore.run(o, fn) : fn();
}

/** True while the current turn is running on the person's own key. */
export function usingOwnKey(): boolean {
  return !!overrideStore.getStore();
}

/** Where this call goes: the person's endpoint inside an override, else the deployment's. */
function endpoint(requestedModel?: string): { url: string; key: string; model: string } {
  const o = overrideStore.getStore();
  if (o) {
    return {
      url: o.baseUrl.replace(/\/+$/, "") + "/chat/completions",
      key: o.apiKey,
      // Their provider does not know the deployment's catalog ids.
      model: (o.model && o.model.trim()) || requestedModel || DEFAULT_MODEL,
    };
  }
  return {
    url: BASE_URL.replace(/\/+$/, "") + "/chat/completions",
    key: API_KEY,
    model: requestedModel || DEFAULT_MODEL,
  };
}

/**
 * A catalog entry. Only `label` and `model` are required; the rest are optional
 * because they are curation metadata the deployment may or may not supply:
 *
 *  - `provider` — who serves the model. Absent means "not declared", NOT "any".
 *    An entry with no provider cannot satisfy a provider preference; the policy
 *    refuses rather than assuming.
 *  - `local` — true only when the model runs on infrastructure the operator
 *    controls. Derived from BASE_URL when not declared, so pointing
 *    BZ_CHAT_BASE_URL at localhost makes the catalog genuinely local.
 *  - `priceInPerMTok` / `priceOutPerMTok` — USD per million tokens. Absent means
 *    "no price map", and the `cheapest` control refuses rather than guessing.
 */
export interface CatalogModel {
  label: string;
  model: string;
  provider?: string;
  local?: boolean;
  priceInPerMTok?: number;
  priceOutPerMTok?: number;
}

const LOCAL_BASE = /^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)\b/i;

/** True when BASE_URL points at operator-controlled infrastructure. */
export const CATALOG_IS_LOCAL = LOCAL_BASE.test(BASE_URL);

/** Provider inferred from BASE_URL when an entry does not declare one. */
export const CATALOG_DEFAULT_PROVIDER = CATALOG_IS_LOCAL
  ? "local"
  : /nousresearch/i.test(BASE_URL)
    ? "nous"
    : "custom";

/** Parsed model catalog from BZ_CHAT_MODELS. */
let _models: CatalogModel[] | null = null;

function getModels(): CatalogModel[] {
  if (_models !== null) return _models;
  const raw = env("BZ_CHAT_MODELS");
  if (!raw) {
    _models = [{ label: "Marvin", model: DEFAULT_MODEL }];
  } else {
    try {
      _models = JSON.parse(raw);
    } catch {
      console.warn("[buzzy/llm] BZ_CHAT_MODELS is not valid JSON — using default");
      _models = [{ label: "Marvin", model: DEFAULT_MODEL }];
    }
  }
  // Normalise: fill provider/local from the deployment's own base URL so a
  // preference can be satisfied without every entry restating the obvious.
  _models = _models!.map((e) => ({
    ...e,
    provider: e.provider ?? CATALOG_DEFAULT_PROVIDER,
    local: e.local ?? CATALOG_IS_LOCAL,
  }));
  return _models!;
}

if (!API_KEY) {
  console.warn("[buzzy/llm] BZ_CHAT_KEY is not set — chat will fail at runtime");
}

/**
 * Full chat-completion result: content + tool calls + usage + latency.
 * Phase 0 of the Tools & Agent Loop plan (plan doc 23): one change, three
 * unlocks — tools, the bounded model loop, and observability.
 */
export interface ToolCall {
  id: string;
  type: string;
  name: string;
  arguments: string;
}

export interface CompletionUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface FullCompletion {
  content: string;
  toolCalls: ToolCall[];
  usage: CompletionUsage | null;
  latencyMs: number;
  model: string;
  finishReason: string | null;
  /**
   * T-16: every attempt this call burned that DID report usage, each with its
   * OWN model — the ladder can move mid-call (a turn mixes models), and one
   * model's prices must never price another's tokens (15620 §3). The answering
   * attempt is the last entry when it reported.
   */
  usageLedger: CallUsage[];
  /**
   * T-16: attempts that ran but reported no usage. Unknown is not zero: the
   * turn's cost_usd stays NULL rather than pricing a known undercount
   * (15620 §3, NULL rule).
   */
  unreportedCalls: number;
}

/** T-16: one attempt's usage, with the model that burned it. */
export interface CallUsage {
  model: string;
  usage: CompletionUsage;
}

/**
 * T-16: what one logical gateway call burned, across every attempt its ladder
 * made. `entries` prices each attempt with its own model; `unreported` counts
 * the attempts that ran but sent no usage — those keep the row's cost NULL.
 */
export interface CallLedger {
  entries: CallUsage[];
  unreported: number;
}

// ── A system message after the person's ──────────────────────────────────────
// Some providers refuse a system message anywhere but first: local Qwen through Ollama
// ("System message must be at the beginning."), Mistral ("Expected last role User or
// Tool (or Assistant with prefix True) for serving but got system"). A person's own AI
// key (withLlmOverride) can point at any of them. BeeZilla says its last word AFTER the
// person's message on purpose (server.ts `afterNotes`: production models obeyed a note
// only there, measured 2026-11-17), so on such a model every turn that carried one
// failed whole (docs/beezilla/CODE-MONKEY.md, "Not done yet", 2026-11-25).
//
// When a provider refuses it, the same request goes once more with each late system
// message folded onto the person's message before it, in their voice (the shape
// pilot.ts ORCHESTRATE_USER_LINE already uses), and that endpoint and model are sent the
// folded shape from then on, in this process. A model that takes the late note is sent
// exactly what it was sent before.

// Consulted only when the request has a late system message, so a match on wording that
// can have another cause ("roles must alternate", from Hugging Face chat templates) costs
// at most one folded resend, whose own error then comes back unchanged.
const LATE_SYSTEM_REFUSAL =
  /system message[s]? (?:must|should|can only|may only) (?:be|appear|come) (?:at the (?:beginning|start)|first)|expected last role\b[\s\S]{0,160}\bbut got system|system (?:role|messages?) (?:is|are) only (?:allowed|supported|permitted) (?:at|as) the (?:beginning|start|first)|conversation roles must alternate/i;

/** True when a provider's error says it refuses a system message after the first message. */
export function refusesLateSystem(errorText: string): boolean {
  return LATE_SYSTEM_REFUSAL.test(errorText);
}

/**
 * The provider's words on a failed request: the error's message and, when the lane kept it,
 * more of the body than the message shows (a gateway can put the reason after an echo of
 * the request).
 */
export function providerWords(err: unknown): string {
  if (!(err instanceof Error)) return "";
  const body = (err as Error & { body?: unknown }).body;
  return typeof body === "string" ? err.message + "\n" + body : err.message;
}

/** An Error for a refused request that keeps up to 4,000 characters of the provider's body. */
export function requestFailed(lane: string, status: number, text: string, shown = 500): Error {
  const e = new Error(`${lane} request failed (${status}): ${text.slice(0, shown)}`) as Error & { body?: string; status?: number };
  e.body = text.slice(0, 4000);
  // CR-65 (#743): the retry rule reads the status — a 429 or a 5xx is worth
  // another attempt (and another model), any other 4xx is not.
  e.status = status;
  return e;
}

/**
 * True when a system message comes anywhere but first. The templates that refuse check the
 * very first message only (Qwen: `message.role == "system" and not loop.first`), so a
 * second system message before the person's is late too.
 */
export function hasLateSystem(messages: ReadonlyArray<{ role: string }>): boolean {
  return messages.some((m, i) => i > 0 && m.role === "system");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function withNote(content: unknown, note: string): unknown {
  if (Array.isArray(content)) return [...content, { type: "text", text: note }];
  const own = textOf(content);
  return own ? own + "\n\n" + note : note;
}

/**
 * The same messages with every system message but the first folded away: onto the nearest
 * person's message before it, or, with none before it, onto the first system message (or
 * sent as a person's message when there is none). Every other message stays where it is,
 * pictures and tool calls included; an empty note is dropped; the input is not changed.
 */
export function foldLateSystem<T extends { role: string; content: unknown }>(messages: ReadonlyArray<T>): T[] {
  const out: T[] = [];
  messages.forEach((m, index) => {
    if (index === 0 || m.role !== "system") { out.push({ ...m }); return; }
    const note = textOf(m.content);
    if (!note.trim()) return;
    let i = out.length - 1;
    while (i >= 0 && out[i]!.role !== "user") i--;
    if (i < 0 && out[0] && out[0].role === "system") i = 0;
    if (i < 0) { out.push({ ...m, role: "user" }); return; }
    out[i] = { ...out[i]!, content: withNote(out[i]!.content, note) } as T;
  });
  return out;
}

/** Endpoints, models and keys that refused a late system message (this process only). */
const foldsLateSystem = new Set<string>();

/** Test seam: forget which endpoints refused. Never called from runtime code. */
export function __resetLateSystemForTests(): void {
  foldsLateSystem.clear();
}

/**
 * Send `messages` with `send`; when the provider refuses a late system message, send them
 * once more folded, and fold at once for that endpoint, model and key from then on. The
 * key is remembered only as a short hash, so one person's provider never decides another
 * person's (a router can serve one model id from several upstreams). `send` must throw,
 * with the provider's words, before it hands anything on, so a refused request has shown
 * the person nothing. Used by the text lanes here and by the spoken lane (voice.ts).
 */
export async function sendLateSystemSafely<T extends { role: string; content: unknown }, R>(
  ep: { url: string; model: string; key?: string },
  messages: ReadonlyArray<T>,
  send: (messages: T[]) => Promise<R>,
  signal = turnSignal(),
): Promise<R> {
  signal?.throwIfAborted();
  if (!hasLateSystem(messages)) return send([...messages]);
  const who = createHash("sha256").update(ep.key || "").digest("hex").slice(0, 12);
  const remembered = ep.url + " " + ep.model + " " + who;
  if (foldsLateSystem.has(remembered)) return send(foldLateSystem(messages));
  try {
    return await send([...messages]);
  } catch (err) {
    signal?.throwIfAborted();
    if (!refusesLateSystem(providerWords(err))) throw err;
    const folded = foldLateSystem(messages);
    if (hasLateSystem(folded)) throw err; // a shape folding can't fix: neither remembered nor resent
    // At most 256 remembered: the oldest is forgotten first (a Set keeps insertion order).
    if (foldsLateSystem.size >= 256) foldsLateSystem.delete(foldsLateSystem.values().next().value as string);
    foldsLateSystem.add(remembered);
    console.warn(`[buzzy/llm] ${ep.model} refuses a system message after the person's; sending it inside their message`);
    return send(folded);
  }
}

// ── Tool messages: the shape, and providers that refuse role "tool" ─────────
// CR-64 (#742): a tool result used to go back to the model as an ordinary
// person-role message, which let a model confuse what a tool returned with what
// the person said. The loop now sends the assistant message that made the calls
// and one `role: "tool"` message per result, carrying the call's id. Most
// OpenAI-compatible providers want exactly that; some refuse it the way others
// refuse a late system message (vLLM's "Conversation roles must alternate",
// a template that only knows user/assistant, a proxy that drops tool_calls and
// then rejects the orphan tool message). The fallback is the shape this product
// shipped until now — the same text as the person's message — and it is used
// only for an endpoint that actually rejected the tool role, remembered for this
// process, exactly like sendLateSystemSafely.

/** One chat message, as the wire takes it. `tool_calls`/`tool_call_id` are the tool shape. */
export interface ChatTurnMessage {
  role: string;
  content: string;
  /** Set on a `tool` message: the id of the call it answers. */
  tool_call_id?: string;
  /** Set on an assistant message that made calls. */
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
}

/** The assistant message that made calls, in the wire's shape (id, type, name, arguments). */
export function assistantToolCallsMessage(
  content: string,
  toolCalls: ReadonlyArray<{ id: string; name: string; arguments: string }>,
): ChatTurnMessage {
  return {
    role: "assistant",
    content: String(content ?? ""),
    tool_calls: toolCalls.map((tc) => ({
      // A provider that sends no id (some local servers) still needs a stable
      // one: the tool message must answer a call this message declared.
      id: tc.id || `call_${tc.name}`,
      type: "function",
      function: { name: tc.name, arguments: tc.arguments || "{}" },
    })),
  };
}

/** One tool result, answering one call by id. `text` is what the tool produced. */
export function toolResultMessage(
  call: { id: string; name: string },
  text: string,
): ChatTurnMessage {
  return {
    role: "tool",
    tool_call_id: call.id || `call_${call.name}`,
    content: String(text ?? ""),
  };
}

/** True when any message in the array is a tool message (the shape a provider may refuse). */
export function hasToolRole(messages: ReadonlyArray<{ role: string }>): boolean {
  return messages.some((m) => m.role === "tool");
}

/**
 * The provider's words that mean "I do not take role: tool here". Deliberately
 * narrow: a match costs one resend in the legacy shape, which is what the
 * product sent before, so the worst case is today's behaviour.
 */
const TOOL_ROLE_REFUSAL =
  /tool[ _-]?(?:role|messages?|calls?)[^\n]{0,80}\b(?:not (?:supported|allowed|permitted|accepted|valid)|unsupported|unknown|invalid|unexpected|must (?:be|follow|come)|did not|does not|is required)\b|(?:role|roles?)\s*["'`]?tool["'`]?[^\n]{0,60}\b(?:not (?:supported|allowed|valid|recognized|recognised)|unknown|invalid)\b|invalid role[^\n]{0,40}tool|unknown role[^\n]{0,40}tool|messages with role\s*["'`]?tool["'`]?[^\n]{0,120}(?:must|cannot|can't)|(?:no|missing|unexpected) tool_call|tool_call_id[^\n]{0,80}(?:not found|invalid|missing|required|unexpected)|conversation roles must alternate/i;

/** True when a provider's error says it refuses the tool role (or the tool shape). */
export function refusesToolRole(errorText: string): boolean {
  return TOOL_ROLE_REFUSAL.test(errorText);
}

/**
 * The same messages in the shape this product sent before CR-64: the assistant's
 * calls dropped (the text it wrote stays), and each tool result folded into a
 * person-role message in front of the words the tool produced. Used only for an
 * endpoint that refused the tool role; the text is unchanged, so nothing a model
 * read before this change is missing.
 */
export function foldToolRoles<T extends ChatTurnMessage>(messages: ReadonlyArray<T>): T[] {
  const out: T[] = [];
  for (const m of messages) {
    if (m.role === "tool") {
      out.push({ role: "user", content: String(m.content ?? "") } as T);
      continue;
    }
    if (m.role === "assistant" && m.tool_calls?.length) {
      const { tool_calls: _drop, ...rest } = m;
      out.push({ ...(rest as unknown as T) });
      continue;
    }
    out.push({ ...m });
  }
  return out;
}

/** Endpoints, models and keys that refused the tool role (this process only). */
const toolRoleFolded = new Set<string>();

/** Test seam: forget which endpoints refused the tool role. Never called from runtime code. */
export function __resetToolRoleForTests(): void {
  toolRoleFolded.clear();
}

/**
 * Send `messages` with `send`; when the provider refuses the tool role, send them
 * once more in the legacy shape, and send that shape at once for the same
 * endpoint, model and key from then on. The key is remembered as a short hash
 * only, so one person's provider never decides another's. `send` must throw,
 * with the provider's words, before handing anything on.
 */
export async function sendToolRoleSafely<T extends ChatTurnMessage, R>(
  ep: { url: string; model: string; key?: string },
  messages: ReadonlyArray<T>,
  send: (messages: T[]) => Promise<R>,
): Promise<R> {
  if (!hasToolRole(messages)) return send([...messages]);
  const who = createHash("sha256").update(ep.key || "").digest("hex").slice(0, 12);
  const remembered = ep.url + " " + ep.model + " " + who;
  if (toolRoleFolded.has(remembered)) return send(foldToolRoles(messages));
  try {
    return await send([...messages]);
  } catch (err) {
    if (!refusesToolRole(providerWords(err))) throw err;
    const folded = foldToolRoles(messages);
    if (hasToolRole(folded)) throw err; // a shape folding can't fix: neither remembered nor resent
    if (toolRoleFolded.size >= 256) toolRoleFolded.delete(toolRoleFolded.values().next().value as string);
    toolRoleFolded.add(remembered);
    console.warn(
      `[buzzy/llm] ${ep.model} refuses the tool role; sending tool results inside the person's message`,
    );
    return send(folded);
  }
}

/**
 * Call the chat completions endpoint, returning everything the wire offers:
 * assistant text, tool calls, token usage, and latency.
 * @param messages — chat messages.
 * @param opts — optional model override, temperature, max tokens, tool schemas.
 */
/**
 * The model answered with nothing: an empty first choice, or thinking with no
 * answer. It is a distinct failure from "the request failed" — one provider having
 * a bad turn — so it carries its own code and the finish reason, and it is the ONLY
 * error that advances the model ladder below (#541).
 */
export class EmptyCompletionError extends Error {
  readonly code = "empty_completion";
  /**
   * The usage the failed attempt DID burn (T-16). postCompletionFull parses
   * usage before it throws, so a "the model said nothing" attempt still cost
   * tokens; without this field the retry loop dropped them on the floor and
   * the turn's cost_usd undercounted every failure it recovered from.
   * Null only when the attempt never got far enough to report usage.
   */
  readonly usage: CompletionUsage | null;
  constructor(
    message: string,
    readonly model: string,
    readonly finishReason: string | null,
    readonly reasoningOnly: boolean,
    usage: CompletionUsage | null = null,
  ) {
    super(message);
    this.name = "EmptyCompletionError";
    this.usage = usage;
  }
}

export function isEmptyCompletion(err: unknown): err is EmptyCompletionError {
  return err instanceof EmptyCompletionError;
}

/**
 * The models to try for one turn, in order: the routed model first, then the rest
 * of the deployment's own catalog. A person's turn should not die because one
 * provider returned an empty completion four times in a row (#541) — but the list
 * never leaves the catalog, so an operator's model choice is still respected.
 */
export function modelLadder(model: string, limit = 3): string[] {
  const out = [model];
  for (const m of getModels()) {
    if (m.model && !out.includes(m.model)) out.push(m.model);
    if (out.length >= limit) break;
  }
  return out;
}

// ── CR-65 (#743): the retry budget, the per-call clock, and the abort ────────
// Before this, modelLadder moved only on an empty completion: a 5xx, a timeout
// or a dropped connection ended the person's turn, and nothing carried an abort
// from the request into the model call or a tool, so a turn kept spending after
// the person left the page. Three rules now, and no others:
//   - a transport failure (timeout, 429, 5xx, reset) gets ONE retry on the same
//     model, then moves down the ladder; 3 attempts and 20 s per logical call;
//   - after a side-effecting tool has run this turn, a transport failure fails
//     instead of retrying (a second provider could repeat what already happened);
//   - an abort stops everything at once, and is never retried or laddered.

/** A buffered call's whole-response wall clock. */
export const LLM_TIMEOUT_MS = 45_000;
/** A streamed call must produce its first word within this. */
export const LLM_FIRST_TOKEN_MS = 10_000;
/** Attempts one logical call may make, and the wall clock they share. */
export const RETRY_MAX_ATTEMPTS = 3;
export const RETRY_BUDGET_MS = 20_000;
/** Wait before retrying on the same model; grows with each attempt. */
export const RETRY_BACKOFF_MS = 400;

/** What one logical call has spent of its retry budget. */
export interface RetryState {
  attempts: number;
  /** When the first attempt failed; 0 until then. */
  firstAt: number;
}

/** True while the retry budget still allows another attempt. */
export function retryBudgetAllows(attempts: number, elapsedMs: number): boolean {
  return attempts < RETRY_MAX_ATTEMPTS && elapsedMs < RETRY_BUDGET_MS;
}

/** Count one failed attempt; true when the budget still allows another. */
export function noteRetry(retry: RetryState): boolean {
  if (retry.firstAt === 0) retry.firstAt = Date.now();
  retry.attempts += 1;
  return retryBudgetAllows(retry.attempts, Date.now() - retry.firstAt);
}

/**
 * The person left (their request was cancelled), so the work stops. Not a
 * provider failure: never retried, never laddered, and the turn it ended is not
 * a paid turn.
 */
export class TurnAbortedError extends Error {
  readonly code = "aborted";
  constructor(message = "The turn stopped: the request was cancelled.") {
    super(message);
    this.name = "TurnAbortedError";
  }
}

/** True for our own abort and for the DOM's (a fetch cancelled by its signal). */
export function isTurnAborted(err: unknown): err is TurnAbortedError {
  if (err instanceof TurnAbortedError) return true;
  return err instanceof Error && err.name === "AbortError";
}

/** Why a transport failure happened — for the retry rule and the person's sentence. */
export type LlmFailureKind = "timeout" | "rate_limit" | "server" | "network";

/** A failure a different model can fix: a timeout, 429, 5xx or a dropped connection. */
export class LlmTransportError extends Error {
  readonly code = "llm_transport";
  /** True when the retry rule forbade trying again (work already done this turn). */
  readonly retrySuppressed: boolean;
  constructor(readonly kind: LlmFailureKind, message: string, opts: { retrySuppressed?: boolean } = {}) {
    super(message);
    this.name = "LlmTransportError";
    this.retrySuppressed = !!opts.retrySuppressed;
  }
}

/**
 * CR-67 (#745): the one place a model call becomes a ledger row.
 *
 * Both lanes below return through here — the buffered one and the streaming one — and
 * every side call in the product reaches them through `chatCompletion` /
 * `chatCompletionFull` / `chatCompletionStream`, so "exactly one row per provider
 * attempt" is a property of this function rather than a rule each caller must keep.
 * The ledger itself decides what a row means; this only says how the call ended.
 *
 * `note` receives what the ladder burned (the same ledger the turn's cost row uses),
 * so an attempt that reported no usage is still recorded — as unknown, never as zero.
 */
async function countedModelCall<T extends { usageLedger: CallUsage[]; unreportedCalls: number; model: string }>(
  run: (note: (ledger: CallLedger) => void) => Promise<T>,
  requestedModel: string | null,
): Promise<T> {
  let seen: CallLedger | null = null;
  const note = (ledger: CallLedger) => { seen = ledger; };
  try {
    const full = await run(note);
    // Awaited on purpose: the row must exist before the turn writes its own cost row,
    // so the two join by turn_id. recordModelCall never throws — a failed write is
    // logged and the reply goes out regardless.
    await recordModelCall({
      ledger: seen ?? { entries: full.usageLedger, unreported: full.unreportedCalls },
      model: full.model || requestedModel,
      status: "ok",
    });
    return full;
  } catch (err) {
    // What the call burned before it failed: an empty completion carries its usage,
    // and a rejected request burned nothing at all (nothing to guess).
    const burned = err instanceof EmptyCompletionError && err.usage
      ? { entries: [{ model: err.model, usage: err.usage }], unreported: 0 }
      : { entries: [] as CallUsage[], unreported: 0 };
    const aborted =
      (err instanceof Error && (/abort/i.test(err.name) || /abort/i.test(err.message))) ||
      (typeof err === "object" && err !== null && (err as { name?: string }).name === "AbortError");
    await recordModelCall({
      ledger: seen ?? burned,
      model: err instanceof EmptyCompletionError ? err.model : requestedModel,
      status: aborted ? "aborted" : "error",
    });
    throw err;
  }
}

/**
 * The kind of transport failure, or null when the error is not one. A 4xx that is
 * not 429 is the request's own fault (a bad key, an unaccepted model): it fails
 * fast, exactly as before.
 */
export function transportKind(err: unknown): LlmFailureKind | null {
  if (err instanceof LlmTransportError) return err.kind;
  if (!(err instanceof Error)) return null;
  const status = (err as Error & { status?: unknown }).status;
  if (typeof status === "number") {
    if (status === 429) return "rate_limit";
    if (status >= 500 && status <= 599) return "server";
    return null;
  }
  if (err.name === "TimeoutError") return "timeout";
  const cause = String((err as Error & { cause?: { code?: unknown } }).cause?.code ?? "");
  if (
    /ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|ENETUNREACH|EAI_AGAIN|ENOTFOUND|socket hang up|other side closed|fetch failed|terminated/i.test(
      err.message + " " + cause,
    )
  ) {
    return "network";
  }
  return null;
}

/**
 * True when the provider rejected the KEY's budget rather than the request —
 * Dec 29 incident: a 402 `key_spend_limit_reached` from the gateway. Deliberately
 * NOT a transportKind: retrying or falling back to another model cannot help
 * while the key is capped, so this must fail fast like a 4xx — but the person
 * gets told it is BeeZilla's side, not asked to check their model in Settings.
 */
export function isProviderSpendLimit(err: unknown): boolean {
  if (err instanceof Error) {
    const status = (err as Error & { status?: unknown }).status;
    if (status === 402) return true;
  }
  return /key_spend_limit_reached|spend limit/i.test(err instanceof Error ? err.message : String(err ?? ""));
}

/**
 * The one policy for "the MODEL PROVIDER is the reason this turn failed" —
 * #20315. The chat lane, the voice lane and the page all read from here, so
 * the same failure gets the same sentence on every surface.
 *
 * Every code returned here means three things to the page:
 *   1. it is not the person's fault — the sentence says whose side it is on;
 *   2. the typed message is kept in the composer (talk.html restores it),
 *      because nothing about the failure invalidates what they wrote;
 *   3. neither sentence ever contains provider internals — no gateway bodies,
 *      no key names, no upstream hosts.
 *
 * `provider_busy` (429) is told apart from `provider_outage` (spend limit,
 * 5xx, timeout, dropped connection) on purpose: busy means "in a moment",
 * outage means "not until we fix our side". `provider_refused` is a 4xx that
 * is not 402/429 — the provider will not accept THIS key or model.
 *
 * `null` = not a provider fault: the caller keeps its own sentence and the
 * page clears the composer.
 */
export function classifyProviderFailure(
  err: unknown,
): { code: "provider_outage" | "provider_busy" | "provider_refused"; reply: string; error: string } | null {
  if (isProviderSpendLimit(err)) {
    return {
      code: "provider_outage",
      reply:
        "Our AI provider is out of budget right now — that's on BeeZilla's side, not yours. Your message wasn't lost; it's still in your box, so you can send it again once we're back.",
      error: "Provider outage — the AI key has reached its spend limit. Retrying won't help until BeeZilla tops it up.",
    };
  }
  const kind = transportKind(err);
  if (kind === "rate_limit") {
    return {
      code: "provider_busy",
      reply:
        "The model's provider is getting too many requests right now — that's on their side, not yours. Your message wasn't lost; it's still in your box, so you can send it again in a moment.",
      error: "The provider is busy — it is rate-limiting requests. This is not your side; try again in a moment.",
    };
  }
  if (kind === "server") {
    return {
      code: "provider_outage",
      reply:
        "The model's provider had a server error, so I stopped — that's on their side, not yours. Your message wasn't lost; it's still in your box, so you can send it again.",
      error: "Provider outage — the model's provider had a server error. Try again in a moment.",
    };
  }
  if (kind === "timeout") {
    return {
      code: "provider_outage",
      reply:
        "The model stopped answering, so I stopped waiting — that's on the provider's side, not yours. Your message wasn't lost; it's still in your box, so you can send it again.",
      error: "The provider stopped answering in time. This is not your side; try again.",
    };
  }
  if (kind === "network") {
    return {
      code: "provider_outage",
      reply:
        "The connection to the model's provider dropped before I had an answer — that's not your side. Your message wasn't lost; it's still in your box, so you can send it again.",
      error: "The connection to the provider dropped. This is not your side; try again.",
    };
  }
  // A 4xx that is not 402/429: the provider refused THIS request. The text is
  // kept too — the fix (Settings → model) does not need the message retyped.
  if (err instanceof Error) {
    const status = (err as Error & { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return {
        code: "provider_refused",
        reply:
          "The model refused this request — the key or the model it names is not accepted. Your message wasn't lost; it's still in your box, so check the model in Settings and send it again.",
        error: "The provider refused this request. Check the model in Settings, then send it again.",
      };
    }
  }
  return null;
}

/**
 * A controller that ends when the clock runs out or the person leaves, each with
 * its OWN reason, so the retry rule can tell a slow provider (try the next model)
 * from an empty room (stop now). `rearm` restarts the clock, which is what a
 * stream uses between chunks.
 */
function callDeadline(ms: number, signal?: AbortSignal): {
  signal: AbortSignal;
  rearm: (ms: number) => void;
  clear: () => void;
} {
  const clock = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (wait: number) => {
    if (timer) clearTimeout(timer);
    if (!Number.isFinite(wait) || wait <= 0) { timer = undefined; return; }
    timer = setTimeout(
      () => clock.abort(new LlmTransportError("timeout", `LLM call timed out after ${Math.round(wait / 1000)}s`)),
      wait,
    );
  };
  arm(ms);
  const onAbort = () => clock.abort(new TurnAbortedError());
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: clock.signal,
    rearm: arm,
    clear: () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/** A fetch failure said in the turn's terms: aborted, timed out, or dropped. */
function asTurnFailure(err: unknown): unknown {
  if (isTurnAborted(err)) return err instanceof TurnAbortedError ? err : new TurnAbortedError();
  const kind = transportKind(err);
  if (!kind) return err;
  const wrapped = new LlmTransportError(kind, err instanceof Error ? err.message : String(err));
  const body = (err as Error & { body?: unknown }).body;
  if (typeof body === "string") (wrapped as Error & { body?: string }).body = body;
  return wrapped;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** How long to wait before the next attempt: grows per attempt, never past the budget. */
function backoffFor(retry: RetryState): number {
  const spent = retry.firstAt ? Date.now() - retry.firstAt : 0;
  return Math.max(0, Math.min(RETRY_BACKOFF_MS * retry.attempts, RETRY_BUDGET_MS - spent));
}

/**
 * One structured line per turn outcome, for the turn trace (CR-63, a sibling PR).
 * The trace lives elsewhere on purpose: this only EMITS the record — nothing here
 * imports it, so the two lanes cannot block each other.
 */
export function turnTraceLine(
  event: "aborted" | "llm_failed" | "llm_fell_back",
  fields: Record<string, unknown> = {},
): string {
  return "[buzzy/turn-trace] " + JSON.stringify({ event, at: new Date().toISOString(), ...fields });
}

/**
 * What the person is told when a turn fails. Never the provider's words: a
 * gateway body can name hosts, keys and upstreams, and none of it tells the
 * person what to do. Every sentence says what happened and offers the retry.
 */
export function personFacingLlmError(err: unknown): string {
  if (isTurnAborted(err)) {
    return "I stopped because you left the conversation, so nothing half-done was saved — send it again whenever you are ready.";
  }
  if (err instanceof LlmTransportError) {
    const stopped =
      err.retrySuppressed
        ? " I had already started on it, so I stopped rather than risk doing anything twice — check what you have before trying again."
        : "";
    const why =
      err.kind === "timeout"
        ? "The model stopped answering, so I stopped waiting."
        : err.kind === "rate_limit"
          ? "The model's provider is taking too many requests right now, so I stopped."
          : err.kind === "server"
            ? "The model's provider had a server error, so I stopped."
            : "The connection to the model's provider dropped before I had an answer.";
    return stopped ? why + stopped : why + " Nothing was saved — try again and I will pick it up from here.";
  }
  return "Something went wrong reaching the model, so I stopped. Nothing was saved — try again in a moment.";
}

/**
 * Call the chat completions endpoint, returning everything the wire offers, and count
 * the call in the usage ledger (CR-67).
 */
export async function chatCompletionFull(
  messages: Array<ChatTurnMessage>,
  opts?: Parameters<typeof chatCompletionFullRaw>[1],
): Promise<FullCompletion> {
  return countedModelCall(
    (note) =>
      chatCompletionFullRaw(messages, {
        ...opts,
        onLedger: (ledger) => { note(ledger); opts?.onLedger?.(ledger); },
      }),
    opts?.model ?? null,
  );
}

async function chatCompletionFullRaw(
  messages: Array<ChatTurnMessage>,
  opts?: {
    model?: string;
    temperature?: number;
    maxTokens?: number;
    tools?: unknown[];
    toolChoice?: string | object;
    /**
     * T-16: fires exactly once per logical call, on success AND on failure,
     * with every attempt the ladder burned (success path also carries the
     * same ledger on the result as usageLedger/unreportedCalls). Side calls
     * (extractDecisions, the interview question) have no other way to be
     * counted — chatCompletion returns only the text, and a call whose race
     * rejects or whose candidate loop moves on still spent the tokens.
     */
    onLedger?: (ledger: CallLedger) => void;
    /** CR-65 (#743): the turn's signal. Aborting it stops this call at once — no retry, no ladder. */
    signal?: AbortSignal;
    /** CR-65: this call's own wall clock. Defaults to LLM_TIMEOUT_MS (45 s). */
    timeoutMs?: number;
    /**
     * CR-65: false once a tool with side effects has run this turn. A transport
     * failure then fails the call instead of retrying or moving down the ladder,
     * because the same request on a second provider could repeat what happened.
     */
    retry?: boolean;
  },
): Promise<FullCompletion> {
  // BZ015: the turn's signal as well as the caller's, so nested calls stop too.
  const signal = turnSignal(opts?.signal);
  // BASE_URL may or may not end in "/v1" — endpoint() joins paths, never new URL()
  // (an absolute path would REPLACE the base path and drop "/v1").
  const ep = endpoint(opts?.model);
  const model = ep.model;
  // A provider that refuses a system message after the person's gets it inside their
  // message instead (sendLateSystemSafely, above).
  // A provider that refuses the tool role gets the results in the person's message
  // instead (sendToolRoleSafely); one that takes it is sent exactly what it was sent
  // before. The late-system fold sits inside: both are shape repairs on the same send.
  return sendToolRoleSafely(ep, messages, (kept) =>
    sendLateSystemSafely(ep, kept, async (sent) => {
    const body: Record<string, unknown> = {
      model,
      messages: sent,
      temperature: opts?.temperature ?? 0.7,
      // Reasoning/thinking models (glm, qwen-thinking, kimi) burn output budget
      // on chain-of-thought before emitting the answer. 512 tokens often left
      // content null (answer never reached), which made the old reasoning-tail
      // fallback surface raw thinking. Give the answer room to appear.
      max_tokens: opts?.maxTokens ?? 2048,
      stream: false,
    };
    if (opts?.tools?.length) {
      body.tools = opts.tools;
      if (opts.toolChoice !== undefined) body.tool_choice = opts.toolChoice;
    }

    // Two tries per model (glm occasionally returns an empty first choice and an
    // immediate retry recovers — dogfood #10004), then the next model in the
    // catalog. Measured on glm-5.3-flash: a fact-bearing message returned an empty
    // first choice 8 times in a row, so two tries on one model is not a ceiling
    // that survives a bad provider day (#541).
    const ladder = modelLadder(model);
    let lastError: unknown = null;
    // T-16: attempts the ladder burns before one answers still spent tokens
    // (the provider reports usage on the empty completion too). They are kept
    // as SEPARATE {model, usage} entries — a dropped attempt may have run on
    // a different ladder model than the winner, and pricing its tokens at the
    // served model's price is the undercount-with-extra-steps this fixes
    // (15665 §4: each call is priced with its own model). An attempt that ran
    // but sent no usage is counted in `unreported` instead: unknown is not
    // zero, so the row's cost stays NULL rather than guessing.
    const droppedEntries: CallUsage[] = [];
    let droppedUnreported = 0;
    // A request that never produced a completion (4xx, refused late system,
    // transport error) is rejected before the model runs — nothing to report,
    // nothing to guess. Hand the side callers what DID burn, then fail.
    const burnedSoFar = () => ({ entries: [...droppedEntries], unreported: droppedUnreported });
    // CR-65 (#743): the retry budget for this logical call. A transport failure
    // gets ONE retry on the same model with backoff, then moves down the ladder;
    // 3 attempts and 20 s in all. Once a tool with side effects has run this turn
    // (opts.retry === false) there is no retry at all — the same request on a
    // second provider could repeat what already happened.
    const retry: RetryState = { attempts: 0, firstAt: 0 };
    let stop = false;
    for (let m = 0; m < ladder.length && !stop; m++) {
      const attemptModel = ladder[m]!;
      let retriedHere = 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        // The person left: do not even send the next attempt.
        if (signal?.aborted) {
          opts?.onLedger?.(burnedSoFar());
          throw new TurnAbortedError();
        }
        body.model = attemptModel;
        if (attempt > 0) {
          body.temperature = Math.min((opts?.temperature ?? 0.7) + 0.2, 1);
        }
        try {
          const full = await postCompletionFull(body, { signal, timeoutMs: opts?.timeoutMs });
          // T-16: the call's ledger is the dropped attempts plus the winner,
          // each with its own model. It rides on the result (the main path
          // reads it there) and through onLedger (the side calls).
          const ledger: CallLedger = {
            entries: [...droppedEntries, ...(full.usage ? [{ model: full.model, usage: full.usage }] : [])],
            unreported: droppedUnreported + (full.usage ? 0 : 1),
          };
          full.usageLedger = ledger.entries;
          full.unreportedCalls = ledger.unreported;
          opts?.onLedger?.(ledger);
          return full;
        } catch (err) {
          lastError = err;
          // The person left mid-call: stop, and never ladder an aborted turn.
          if (isTurnAborted(err)) {
            opts?.onLedger?.(burnedSoFar());
            throw err instanceof TurnAbortedError ? err : new TurnAbortedError();
          }
          if (err instanceof Error && /LLM request failed \((4\d\d)\)/.test(err.message)) {
            // auth/permission errors won't fix themselves — fail fast
            opts?.onLedger?.(burnedSoFar());
            throw err;
          }
          // A refused late system message fails the same way every time: no second try.
          if (refusesLateSystem(providerWords(err))) {
            opts?.onLedger?.(burnedSoFar());
            throw err;
          }
          // "The model said nothing" still moves to the next model (#541): the
          // request reached the model and it answered with nothing.
          if (isEmptyCompletion(err)) {
            // The model DID run — its usage (or its silence) is real either way.
            if (err.usage) droppedEntries.push({ model: err.model, usage: err.usage });
            else droppedUnreported += 1;
            continue;
          }
          // CR-65: a timeout, 429, 5xx or dropped connection is a transport
          // failure. One retry on the same model, then the next model down.
          const kind = transportKind(err);
          if (!kind) {
            opts?.onLedger?.(burnedSoFar());
            throw err;
          }
          if (opts?.retry === false) {
            // Work has already been done this turn: fail with the clear message
            // that nothing was retried, instead of risking it twice.
            opts?.onLedger?.(burnedSoFar());
            throw new LlmTransportError(kind, err instanceof Error ? err.message : String(err), {
              retrySuppressed: true,
            });
          }
          if (!noteRetry(retry)) {
            // The budget is spent (3 attempts or 20 s): stop, do not reach for
            // another model — it would be a fourth attempt.
            console.warn(`[buzzy/llm] ${attemptModel} ${kind} — retry budget spent after ${retry.attempts} attempt(s)`);
            stop = true;
            break;
          }
          if (retriedHere < 1) {
            retriedHere += 1;
            const wait = backoffFor(retry);
            console.warn(`[buzzy/llm] ${attemptModel} ${kind} — retrying the same model in ${wait}ms`);
            await sleep(wait);
            continue;
          }
          // This model already had its one retry: a neighbour may answer.
          if (m + 1 < ladder.length) {
            console.warn(`[buzzy/llm] ${attemptModel} ${kind} again — trying ${ladder[m + 1]!}`);
          }
          break;
        }
      }
      if (!stop && m + 1 < ladder.length && isEmptyCompletion(lastError)) {
        console.warn(`[buzzy/llm] empty completion twice on ${attemptModel} — trying ${ladder[m + 1]!}`);
      }
    }
    const last = lastError instanceof Error ? lastError : new Error("LLM call failed");
    if (isEmptyCompletion(lastError)) {
      console.error(
        `[buzzy/llm] gave up after ${ladder.length} model(s) [${ladder.join(", ")}]: ${last.message}`,
      );
      // T-16: the turn may still price what this call burned before it gave
      // up (a side call's candidate loop moves on to the next model; those
      // tokens were spent). Every attempt — including the last — already
      // landed in droppedEntries when its catch ran, so the ledger is simply
      // what was dropped.
      opts?.onLedger?.({ entries: [...droppedEntries], unreported: droppedUnreported });
    } else if (transportKind(lastError)) {
      opts?.onLedger?.(burnedSoFar());
      console.error(`[buzzy/llm] gave up after ${retry.attempts} attempt(s): ${transportKind(lastError)}`);
    }
    throw last;
    }, signal),
  );
}

/**
 * The stream lane's options. CR-65's turn signal, clock and no-retry-after-work
 * rule ride on the same object CR-67's counter wraps, so the counting lane needs
 * no second signature.
 */
interface StreamOpts {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** CR-65 (#743): the turn's signal — an abort stops the read at once. */
  signal?: AbortSignal;
  /** CR-65: how long the first word may take (default LLM_FIRST_TOKEN_MS, 10 s). */
  firstTokenMs?: number;
  /** CR-65: false once a side-effecting tool has run this turn — no retry, no ladder. */
  retry?: boolean;
}

/**
 * Streaming text lane. The buffered call is why a typed turn showed nothing for
 * 9-13s: the client waited for the WHOLE reply before painting a word. This
 * streams deltas so the first words land at TTFT (~1s) instead of at the end.
 *
 * Tool turns stay on the buffered path — a tool call needs the complete
 * assistant message before anything can be executed.
 */
export async function chatCompletionStream(
  messages: Array<{ role: string; content: string }>,
  opts: StreamOpts | undefined,
  onText: (delta: string) => void,
  _ladder?: string[],
): Promise<FullCompletion> {
  return countedModelCall(
    () => chatCompletionStreamRaw(messages, opts, onText, _ladder),
    opts?.model ?? null,
  );
}

async function chatCompletionStreamRaw(
  messages: Array<{ role: string; content: string }>,
  opts: StreamOpts | undefined,
  onText: (delta: string) => void,
  // Internal: the ladder this call belongs to, so a retry moves to the next model
  // instead of restarting at the top. Callers never pass this.
  _ladder?: string[],
  // Internal: the retry budget this ladder has spent (CR-65). Callers never pass this.
  _retry?: RetryState,
): Promise<FullCompletion> {
  const signal = turnSignal(opts?.signal);
  if (signal?.aborted) throw new TurnAbortedError();
  const ep = endpoint(opts?.model);
  // The "How it works" box (boardTrace.ts): each attempt is one blue line, with its model and who
  // serves it. A retry on the next model is its own line (it runs this function again).
  const span = traceModel({ model: ep.model, url: ep.url, purpose: "reply", stream: true });
  try {
    const full = await streamAttempt(messages, opts, onText, span, _ladder, _retry);
    span.done(`Streamed ${full.content.length.toLocaleString("en-US")} chars of answer, word by word`,
      { served: full.model, tokensIn: full.usage?.promptTokens, tokensOut: full.usage?.completionTokens });
    return full;
  } catch (err) {
    span.fail(traceWords(err));
    throw err;
  }
}

async function streamAttempt(
  messages: Array<{ role: string; content: string }>,
  opts: StreamOpts | undefined,
  onText: (delta: string) => void,
  span: TraceSpan,
  _ladder: string[] | undefined,
  _retry: RetryState | undefined,
): Promise<FullCompletion> {
  const ep = endpoint(opts?.model);
  const model = ep.model;
  // The turn's signal (cancel / leaving), joined with the caller's own.
  const signal = turnSignal(opts?.signal);
  const ladder = _ladder ?? modelLadder(model);
  const retry = _retry ?? { attempts: 0, firstAt: 0 };
  const started = Date.now();
  // CR-65 (#743): the first word within 10 s, and no 45 s of silence between
  // words after it — a stream that stalls is a named timeout, not a turn that
  // never ends. The turn's signal ends it the moment the person leaves.
  const deadline = callDeadline(opts?.firstTokenMs ?? LLM_FIRST_TOKEN_MS, signal);
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let finishReason: string | null = null;
  let completed = false;
  let servedModel = model;
  // T-16: the usage frame arrives last, with choices:[] and a top-level
  // usage{prompt_tokens,completion_tokens,total_tokens}. The skip below stays
  // (there is no content to take from that frame) — this local is what turns
  // a streamed row from permanent NULL into a priced one.
  let streamUsage: CompletionUsage | null = null;
  // Whether any word reached the person. A retry is only safe while nothing did:
  // resending after a partial answer would say the first half twice (#541).
  let emitted = false;
  try {
  // A refusal comes back before any words, so resending it folded never repeats a word.
  const res = await sendLateSystemSafely(ep, messages, async (sent) => {
    const r = await fetch(ep.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ep.key}` },
      body: JSON.stringify({
        model,
        messages: sent,
        temperature: opts?.temperature ?? 0.7,
        max_tokens: opts?.maxTokens ?? 2048,
        stream: true,
        // T-16: without this the gateway sends no usage frame at all, every
        // streamed (typed) turn answered with usage: null and its row stayed
        // unpriced — "Spent this month" froze (15665 §1).
        stream_options: { include_usage: true },
      }),
      signal: deadline.signal,
    });
    if (!r.ok || !r.body) {
      const text = r.ok ? "no body" : await r.text();
      throw requestFailed("LLM", r.status, text);
    }
    return r;
  }, signal);

  // send() above already threw when there was no body; this only tells TypeScript.
  if (!res.body) throw new Error(`LLM request failed (${res.status}): no body`);
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        signal?.throwIfAborted();
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        if (payload === "[DONE]") { completed = true; continue; }
        let parsed: any;
        try { parsed = JSON.parse(payload); } catch { continue; }
        if (parsed.error) throw new Error("LLM stream interrupted by provider error");
        if (parsed.model) servedModel = String(parsed.model);
        // T-16: read the usage BEFORE the choices:[] skip drops the frame. An
        // all-zero usage object is a real zero and flows through; a frame that
        // never arrives leaves streamUsage null — unknown, not zero.
        if (parsed.usage && typeof parsed.usage === "object") {
          streamUsage = {
            promptTokens: parsed.usage.prompt_tokens ?? 0,
            completionTokens: parsed.usage.completion_tokens ?? 0,
            totalTokens: parsed.usage.total_tokens ?? 0,
          };
        }
        const choice = parsed.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta?.content;
        if (typeof delta === "string" && delta) {
          content += delta;
          emitted = true;
          // CR-65: past the first word, the clock is silence between words.
          deadline.rearm(LLM_TIMEOUT_MS);
          onText(delta);
        }
        if (choice.finish_reason) finishReason = String(choice.finish_reason);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  signal?.throwIfAborted();
  if (!completed && !finishReason) throw new Error("LLM stream interrupted before completion");
  } catch (err) {
    // CR-65 (#743): nothing reached the person, so the SAME call on the next
    // model is safe — the buffered lane's rule. An aborted turn, and a turn that
    // has already done something, are not retried.
    const failure = asTurnFailure(err);
    if (!emitted && !isTurnAborted(failure) && opts?.retry !== false) {
      const next = ladder[ladder.indexOf(model) + 1];
      if (next && noteRetry(retry)) {
        const wait = backoffFor(retry);
        console.warn(
          `[buzzy/llm] stream from ${model} failed (${transportKind(failure) ?? "error"}) — trying ${next} in ${wait}ms`,
        );
        span.fail(`It did not answer (${transportKind(failure) ?? "error"}), so the next model tries: ${next}`);
        await sleep(wait);
        // CR-67: the raw lane, so the retried attempt is an ATTEMPT of this one
        // logical call — the outer `chatCompletionStream` writes its single ledger
        // row (with this failure counted as an unreported attempt below), instead of
        // a second counted call writing a second row for the same call.
        const again = await chatCompletionStreamRaw(messages, { ...(opts ?? {}), model: next }, onText, ladder, retry);
        // T-16: the failed attempt may have burned tokens the provider never
        // reported — unknown is not zero, so the row stays unpriced.
        return { ...again, unreportedCalls: again.unreportedCalls + 1 };
      }
    }
    throw failure;
  } finally {
    deadline.clear();
  }
  // A provider can end a stream cleanly having said nothing (glm-5.3-flash does
  // this on fact-bearing input — #541). Nothing was emitted, so another model can
  // answer without the person ever seeing the failed attempt.
  if (!content.trim()) {
    const next = ladder[ladder.indexOf(model) + 1];
    if (next && !emitted) {
      console.warn(`[buzzy/llm] empty stream from ${servedModel} — retrying on ${next}`);
      span.fail(`Said nothing, so the next model tries: ${next}`);
      // CR-67: the raw lane, so one logical call writes one ledger row — the outer
      // `chatCompletionStream` already counts this retry, merged into its own ledger.
      const retry2 = await chatCompletionStreamRaw(messages, { ...(opts ?? {}), model: next }, onText, ladder);
      // T-16: this attempt ran and burned (or silently failed to report) its
      // tokens before the retry. Its entry rides in front of the retry's own
      // ledger, each priced with its OWN model — the dropped attempt did not
      // run on the model that answered (15665 §4).
      const prior: CallUsage[] = streamUsage ? [{ model: servedModel, usage: streamUsage }] : [];
      return {
        ...retry2,
        usageLedger: [...prior, ...retry2.usageLedger],
        unreportedCalls: retry2.unreportedCalls + (streamUsage ? 0 : 1),
      };
    }
    throw new EmptyCompletionError(
      `LLM streamed no content [model=${servedModel} finish=${finishReason ?? "none"}]`,
      servedModel, finishReason, false, streamUsage,
    );
  }
  return {
    content: content.trim(),
    toolCalls: [],
    usage: streamUsage,
    // T-16: the streamed call's ledger — an entry when the gateway reported
    // usage, and unreportedCalls=1 when it did not (the row then stays NULL,
    // never 0: unknown is not free).
    usageLedger: streamUsage ? [{ model: servedModel, usage: streamUsage }] : [],
    unreportedCalls: streamUsage ? 0 : 1,
    latencyMs: Date.now() - started,
    model: servedModel,
    finishReason,
  };
}

/** One wire call's parsed body, exactly as the provider sent it. */
interface RawCompletion {
  choices?: Array<{
    message?: {
      content?: string;
      reasoning?: string;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  } | null;
  model?: string;
}

/**
 * The POST itself, inside the call's clock and the turn's signal (CR-65). Every
 * failure is said in the turn's terms: an abort, a timeout, a 429/5xx, or a
 * connection that dropped — or, for a 4xx that is not 429, the provider's own
 * refusal, unchanged, so it fails fast as it always did.
 */
async function postCompletionJson(
  ep: { url: string; key: string },
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<RawCompletion> {
  try {
    const res = await fetch(ep.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ep.key}`,
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw requestFailed("LLM", res.status, text);
    }
    return (await res.json()) as RawCompletion;
  } catch (err) {
    throw asTurnFailure(err);
  }
}

/** A failed call's reason, short and without anything secret (no key ever reaches an error here). */
function traceWords(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err ?? "");
  return m.replace(/Bearer\s+\S+/gi, "Bearer …").replace(/\s+/g, " ").slice(0, 200) || "The call failed";
}

async function postCompletionFull(
  body: Record<string, unknown>,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<FullCompletion> {
  const ep = endpoint(typeof body.model === "string" ? body.model : undefined);
  // The "How it works" box (boardTrace.ts): every buffered call is one blue line, retries included.
  const tools = Array.isArray(body.tools) ? body.tools.length : 0;
  const span = traceModel({ model: ep.model, url: ep.url, purpose: tools ? "reply with tools" : "answer" });
  try {
    const out = await postCompletionOnce(body, opts);
    const calls = out.toolCalls.map((tc) => tc.name).filter(Boolean);
    span.done(
      calls.length
        ? `Asked to use ${calls.join(", ")}`
        : `${out.content.length.toLocaleString("en-US")} chars of answer${tools ? ` · ${tools} tools offered` : ""}`,
      { served: out.model, tokensIn: out.usage?.promptTokens, tokensOut: out.usage?.completionTokens },
    );
    return out;
  } catch (err) {
    span.fail(traceWords(err));
    throw err;
  }
}

async function postCompletionOnce(
  body: Record<string, unknown>,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<FullCompletion> {
  const ep = endpoint(typeof body.model === "string" ? body.model : undefined);
  const started = Date.now();
  // CR-65 (#743): every buffered call runs inside its own clock (45 s by
  // default) and inside the turn's signal, so a hung provider is a named
  // timeout — not a turn that never ends — and a person who left stops it.
  const deadline = callDeadline(opts?.timeoutMs ?? LLM_TIMEOUT_MS, opts?.signal);
  let json: RawCompletion;
  try {
    json = await postCompletionJson(ep, body, deadline.signal);
  } finally {
    deadline.clear();
  }

  const msg = json.choices?.[0]?.message;
  const content = msg?.content?.trim() ?? "";

  // Tool calls: a tool-call turn legitimately has empty content, so the
  // guards below only fire when there are ALSO no tool calls.
  const toolCalls: ToolCall[] = (msg?.tool_calls ?? [])
    .map((tc) => ({
      id: tc.id ?? "",
      type: tc.type ?? "function",
      name: tc.function?.name ?? "",
      arguments: tc.function?.arguments ?? "{}",
    }))
    .filter((tc) => tc.name !== "");

  const usage = json.usage
    ? {
        promptTokens: json.usage.prompt_tokens ?? 0,
        completionTokens: json.usage.completion_tokens ?? 0,
        totalTokens: json.usage.total_tokens ?? 0,
      }
    : null;

  // Thinking models may also return the answer in a `reasoning`-adjacent field
  // ONLY when the provider folds it into content. We never surface chain-of-
  // thought: if content is present, use it as-is; `reasoning` is disregarded
  // entirely (the old fallback leaked raw reasoning — dogfood B1).
  if (!content && toolCalls.length === 0) {
    const servedModel = String(json.model ?? body.model ?? "");
    const finish = json.choices?.[0]?.finish_reason ?? null;
    if (msg?.reasoning?.trim()) {
      // No answer text this turn — the model spent the budget on thinking.
      // Throw so the retry loop recovers rather than ever returning
      // chain-of-thought as the reply. T-16: the parse above already read
      // usage, so carry it out on the error — the attempt is not free.
      throw new EmptyCompletionError(
        `LLM returned reasoning only (no content) [model=${servedModel} finish=${finish ?? "none"}]`,
        servedModel, finish, true, usage,
      );
    }
    throw new EmptyCompletionError(
      `LLM returned no content in first choice [model=${servedModel} finish=${finish ?? "none"}]`,
      servedModel, finish, false, usage,
    );
  }

  return {
    content,
    toolCalls,
    usage,
    // T-16: a single buffered attempt — its ledger is itself when it reported
    // usage, or one unreported call when it did not (chatCompletionFull owns
    // the ladder merge; postCompletionFull answers exactly one attempt).
    usageLedger: usage ? [{ model: json.model ?? String(body.model ?? ""), usage }] : [],
    unreportedCalls: usage ? 0 : 1,
    latencyMs: Date.now() - started,
    model: json.model ?? String(body.model ?? ""),
    finishReason: json.choices?.[0]?.finish_reason ?? null,
  };
}

/**
 * Call the chat completions endpoint.
 * @param messages — chat messages.
 * @param opts — optional model override, temperature, max tokens.
 * @returns the assistant text from the first choice.
 */
export async function chatCompletion(
  messages: Array<{ role: string; content: string }>,
  opts?: {
    model?: string;
    temperature?: number;
    maxTokens?: number;
    /** T-16: the usage this call burned (with the model that burned it), so a
     *  caller can add a side call to the turn's ledger — chatCompletion returns
     *  only the text, and before this the extraction and question calls were
     *  invisible to the row's cost. Called only when the provider sent usage. */
    onUsage?: (usage: CompletionUsage, model: string) => void;
    /**
     * T-16: fires exactly once per logical call, success or failure, with
     * every attempt the ladder burned (see chatCompletionFull). Side calls
     * that completed WITHOUT usage land here with unreported >= 1 — their
     * turn's cost_usd then stays NULL instead of being priced without them
     * (15665 §5). Passed straight through to chatCompletionFull.
     */
    onLedger?: (ledger: CallLedger) => void;
    /** CR-65 (#743): passed straight to chatCompletionFull — the turn's signal,
     *  its per-call clock, and the no-retry-after-work rule. */
    signal?: AbortSignal;
    timeoutMs?: number;
    retry?: boolean;
  },
): Promise<string> {
  const full = await chatCompletionFull(messages, opts);
  if (full.usage) opts?.onUsage?.(full.usage, full.model);
  return full.content;
}

export { getModels };

/**
 * Test seam: install a synthetic catalog (or clear the memoised one) so the
 * policy can be exercised against catalogs the deployment does not have — no
 * local models, no price map, several providers. Never called from runtime code.
 */
export function __resetModelCatalogForTests(next?: CatalogModel[]): void {
  _models = next ?? null;
}

/**
 * Resolve a client-supplied model reference to a real catalog model id.
 * Accepts a friendly label ("Marvin") or a legacy raw id. Undefined when the
 * reference isn't in the catalog. The client only ever sees labels — raw ids
 * never cross the wire (dogfood B3).
 */
export function resolveModel(labelOrModel?: string): string | undefined {
  if (!labelOrModel) return undefined;
  const models = getModels();
  const byLabel = models.find((m) => m.label === labelOrModel);
  if (byLabel) return byLabel.model;
  const byModel = models.find((m) => m.model === labelOrModel);
  return byModel?.model;
}

/**
 * A reasoning-capable model id from the catalog, if one is present — used for
 * high-stakes job types (legal, technical) where a thinking model helps.
 * Undefined when the catalog has no obvious reasoning entry, so callers fall
 * back to the default.
 */
export function resolveReasoningModel(): string | undefined {
  const m = getModels().find((x) => /think|reason|kimi|qwen/i.test((x.label || "") + " " + (x.model || "")));
  return m?.model;
}
