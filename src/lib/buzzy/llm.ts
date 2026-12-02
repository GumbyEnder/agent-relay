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
  const e = new Error(`${lane} request failed (${status}): ${text.slice(0, shown)}`) as Error & { body?: string };
  e.body = text.slice(0, 4000);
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
): Promise<R> {
  if (!hasLateSystem(messages)) return send([...messages]);
  const who = createHash("sha256").update(ep.key || "").digest("hex").slice(0, 12);
  const remembered = ep.url + " " + ep.model + " " + who;
  if (foldsLateSystem.has(remembered)) return send(foldLateSystem(messages));
  try {
    return await send([...messages]);
  } catch (err) {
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

/**
 * Call the chat completions endpoint, returning everything the wire offers:
 * assistant text, tool calls, token usage, and latency.
 * @param messages — chat messages.
 * @param opts — optional model override, temperature, max tokens, tool schemas.
 */
export async function chatCompletionFull(
  messages: Array<{ role: string; content: string }>,
  opts?: {
    model?: string;
    temperature?: number;
    maxTokens?: number;
    tools?: unknown[];
    toolChoice?: string | object;
  },
): Promise<FullCompletion> {
  // BASE_URL may or may not end in "/v1" — endpoint() joins paths, never new URL()
  // (an absolute path would REPLACE the base path and drop "/v1").
  const ep = endpoint(opts?.model);
  const model = ep.model;
  // A provider that refuses a system message after the person's gets it inside their
  // message instead (sendLateSystemSafely, above).
  return sendLateSystemSafely(ep, messages, async (sent) => {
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

    // One retry on an empty/failed completion — glm occasionally returns an
    // empty first choice; a single immediate retry usually recovers (dogfood #10004).
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        body.temperature = Math.min((opts?.temperature ?? 0.7) + 0.2, 1);
      }
      try {
        return await postCompletionFull(body);
      } catch (err) {
        lastError = err;
        if (err instanceof Error && /LLM request failed \((4\d\d)\)/.test(err.message)) {
          throw err; // auth/permission errors won't fix themselves — fail fast
        }
        // A refused late system message fails the same way every time: no second try.
        if (refusesLateSystem(providerWords(err))) throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("LLM call failed");
  });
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
  opts: { model?: string; temperature?: number; maxTokens?: number } | undefined,
  onText: (delta: string) => void,
): Promise<FullCompletion> {
  const ep = endpoint(opts?.model);
  const model = ep.model;
  const started = Date.now();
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
      }),
    });
    if (!r.ok || !r.body) {
      const text = r.ok ? "no body" : await r.text();
      throw requestFailed("LLM", r.status, text);
    }
    return r;
  });

  // send() above already threw when there was no body; this only tells TypeScript.
  if (!res.body) throw new Error(`LLM request failed (${res.status}): no body`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let finishReason: string | null = null;
  let completed = false;
  let servedModel = model;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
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
      const choice = parsed.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta?.content;
      if (typeof delta === "string" && delta) {
        content += delta;
        onText(delta);
      }
      if (choice.finish_reason) finishReason = String(choice.finish_reason);
    }
  }
  if (!completed && !finishReason) throw new Error("LLM stream interrupted before completion");
  return {
    content: content.trim(),
    toolCalls: [],
    usage: null,
    latencyMs: Date.now() - started,
    model: servedModel,
    finishReason,
  };
}

async function postCompletionFull(body: Record<string, unknown>): Promise<FullCompletion> {
  const ep = endpoint(typeof body.model === "string" ? body.model : undefined);
  const started = Date.now();

  const res = await fetch(ep.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ep.key}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw requestFailed("LLM", res.status, text);
  }

  const json = (await res.json()) as {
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
  };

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
    if (msg?.reasoning?.trim()) {
      // No answer text this turn — the model spent the budget on thinking.
      // Throw so the retry loop recovers rather than ever returning
      // chain-of-thought as the reply.
      throw new Error("LLM returned reasoning only (no content)");
    }
    throw new Error("LLM returned no content in first choice");
  }

  return {
    content,
    toolCalls,
    usage,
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
  opts?: { model?: string; temperature?: number; maxTokens?: number },
): Promise<string> {
  const full = await chatCompletionFull(messages, opts);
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
