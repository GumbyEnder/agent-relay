/**
 * What a turn really did, step by step, for the "How it works" box on the board.
 *
 * Owner, 2026-12-08 (docs/decisions/see-how-it-works.md): "whenever you use Bzilla … when you give
 * it any command … it shows the orchestration behind that command in real time in a small box …
 * detailed technical orchestration … You would also see the inference flowing in and which model it
 * is … cloud provider or local provider … The idea is to teach people how what happens in the
 * background works."
 *
 * So the turn reports its own steps as it takes them, and every model call reports itself where it
 * is made (llm.ts, voice.ts, art.ts, vision.ts), so none is left out and nothing is invented. One
 * turn's events travel to the page as the chat stream's `trace` events (chat.nitro.ts), and the page
 * draws them (whiteboard.js, the "How it works" box).
 *
 * Not turnTrace.ts: that one (CR-63) writes one record per turn to the database for the logs; this
 * one only streams the turn's steps to the page that asked, and stores nothing.
 *
 * The tracer rides an AsyncLocalStorage, like the person's own AI key does (llm.ts
 * withLlmOverride): two people's turns running at once never write into each other's box, and code
 * outside a turn (a background job, a test) traces nothing at all.
 *
 * The shape of one event (all words short, all numbers whole):
 *   turn   the turn's own id, so a late event never lands in the next turn's drawing
 *   id     "s3" for a step, "m2" for a model call; one id is sent again as it changes
 *   kind   chat (the message coming in) · step · tool (a tool a step used) · model · output
 *   label  a few words: "Load agent.md", "Search the web"
 *   detail the technical line under it: "persona 2,140 chars · 4 rules", "query: weather austin"
 *   after  the step this one follows (the line between them)
 *   under  for a tool: the step that called it
 *   into   for a model: the step it answered for (where its blue line goes)
 *   state  running · done · failed
 *   at     ms after the turn began; ms: how long it took, once it is done
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export type TraceKind = "chat" | "step" | "tool" | "model" | "output";
export type TraceState = "running" | "done" | "failed";

export interface TraceEvent {
  turn: string;
  id: string;
  kind: TraceKind;
  label: string;
  detail?: string;
  after?: string;
  under?: string;
  into?: string;
  state: TraceState;
  at: number;
  ms?: number;
  /** A model call: the model asked for, the one that answered, who served it and where. */
  model?: string;
  served?: string;
  provider?: string;
  where?: "cloud" | "local";
  /** What the model call was for: "reply", "look at a picture", "make a picture"… */
  purpose?: string;
  stream?: boolean;
  tokensIn?: number;
  tokensOut?: number;
}

export type TraceSink = (e: TraceEvent) => void;

/**
 * What one turn may draw: steps, the tools under them (a browser job's actions are tools) and model
 * calls each have their own allowance, so a long browser job never crowds out the steps after it.
 * "Sent to chat" is always sent. In all well under what the box keeps (board-trace.js, 140).
 */
export const TRACE_MAX_STEPS = 40;
export const TRACE_MAX_TOOLS = 40;
export const TRACE_MAX_MODELS = 40;
const LABEL_MAX = 60;
const DETAIL_MAX = 300;

interface Tracer {
  turn: string;
  started: number;
  sink: TraceSink;
  seq: number;
  steps: number;
  toolCount: number;
  models: number;
  /** The last top-level step: the next one follows it. */
  last: string | null;
  /** Steps still running, newest last: a model call or a tool belongs to the newest. */
  open: string[];
  /** Every span not yet finished, so the end of the turn can close what was left open. */
  live: Map<string, TraceEvent>;
  ended: boolean;
  /** The board's live steps (server.ts FlowStep) already drawn here, by their flow id. */
  flows: Map<string, TraceSpan>;
  /** A browser job's current action (one drawn step at a time under the job). */
  browserAct: Map<string, TraceSpan>;
  /** Tools running now, by name (a tool may run twice in a turn: each is its own span). */
  tools: Map<string, TraceSpan[]>;
  /** Flow ids drawn once per turn whatever they say later (agent.md, the board). */
  once: Set<string>;
}

const store = new AsyncLocalStorage<Tracer>();

function clip(s: unknown, n: number): string {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
}

/**
 * Anything that looks like a secret comes out of the words, whoever wrote them (a provider's error,
 * a page's title): the box is streamed to the page and kept with the board.
 */
export function scrub(text: string): string {
  return String(text ?? "")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 …")
    .replace(/\b(?:sk|pk|rk|xox[abpr]|ghp|gho|github_pat|glpat|AKIA)[-_][A-Za-z0-9_-]{8,}/g, "…")
    .replace(/([?&;](?:api[_-]?key|key|token|access_token|auth|password|secret|sig|signature)=)[^&\s]+/gi, "$1…")
    .replace(/((?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*["']?)[^\s"',;}]{6,}/gi, "$1…");
}

function send(t: Tracer, e: TraceEvent): void {
  try {
    const out = { ...e };
    if (out.detail) out.detail = scrub(out.detail);
    out.label = scrub(out.label);
    t.sink(out);
  } catch {
    /* the box is a window on the turn; it never breaks the turn */
  }
}

/** A span: something that starts now and finishes later. Finishing twice does nothing. */
export interface TraceSpan {
  readonly id: string | null;
  /** Finished well; `detail` replaces the line under the label when given. */
  done(detail?: string, extra?: Partial<Pick<TraceEvent, "served" | "tokensIn" | "tokensOut" | "label">>): void;
  /** Did not work; the reason goes under the label. */
  fail(detail?: string): void;
  /** A new line under the label while it is still running. */
  note(detail: string): void;
}

const NONE: TraceSpan = { id: null, done() {}, fail() {}, note() {} };

function finish(t: Tracer, e: TraceEvent, state: TraceState, detail?: string, extra?: Partial<TraceEvent>): void {
  if (!t.live.has(e.id)) return;
  t.live.delete(e.id);
  t.open = t.open.filter((id) => id !== e.id);
  e.state = state;
  e.ms = Math.max(0, Date.now() - t.started - e.at);
  if (detail != null && clip(detail, DETAIL_MAX)) e.detail = clip(detail, DETAIL_MAX);
  if (extra) {
    if (extra.served) e.served = clip(extra.served, 120);
    if (extra.label) e.label = clip(extra.label, LABEL_MAX);
    if (typeof extra.tokensIn === "number" && extra.tokensIn >= 0) e.tokensIn = Math.round(extra.tokensIn);
    if (typeof extra.tokensOut === "number" && extra.tokensOut >= 0) e.tokensOut = Math.round(extra.tokensOut);
  }
  send(t, e);
}

function spanOf(t: Tracer, e: TraceEvent): TraceSpan {
  return {
    id: e.id,
    done: (detail, extra) => finish(t, e, "done", detail, extra),
    fail: (detail) => finish(t, e, "failed", detail),
    note: (detail) => {
      if (!t.live.has(e.id)) return;
      const d = clip(detail, DETAIL_MAX);
      if (!d || d === e.detail) return;
      e.detail = d;
      send(t, e);
    },
  };
}

/**
 * Run `fn` (one turn) with its steps going to `sink`. Without a sink it simply runs. The chat
 * message itself is the first thing in the box: "Chat", what came in, how long it is.
 */
export async function withBoardTrace<T>(
  sink: TraceSink | null | undefined,
  first: { message: string; surface?: string },
  fn: () => Promise<T>,
): Promise<T> {
  if (!sink) return fn();
  const t: Tracer = {
    turn: "t" + Date.now().toString(36) + randomBytes(3).toString("hex"),
    started: Date.now(),
    sink,
    seq: 0,
    steps: 0,
    toolCount: 0,
    models: 0,
    last: null,
    open: [],
    live: new Map(),
    ended: false,
    flows: new Map(),
    browserAct: new Map(),
    tools: new Map(),
    once: new Set(),
  };
  return store.run(t, async () => {
    const words = clip(first.message, 400);
    const chat: TraceEvent = {
      turn: t.turn,
      id: "s0",
      kind: "chat",
      label: "Chat",
      detail: `${first.surface === "voice" ? "Spoken" : "Typed"} · ${words.length.toLocaleString("en-US")} chars · “${clip(words, 120)}”`,
      state: "done",
      at: 0,
      ms: 0,
    };
    t.last = chat.id;
    send(t, chat);
    try {
      return await fn();
    } finally {
      closeAll(t);
    }
  });
}

/** Anything still open when the turn ends was cut short; it is closed so the box never spins for ever. */
function closeAll(t: Tracer): void {
  for (const e of [...t.live.values()]) finish(t, e, e.kind === "model" ? "failed" : "done", e.kind === "model" ? "Stopped when the turn ended" : undefined);
  t.ended = true;
}

/** Is a turn being traced here? (Cheap checks before building a detail line.) */
export function tracing(): boolean {
  const t = store.getStore();
  return !!t && !t.ended;
}

/**
 * A step of the turn starts. Steps follow one another: each one's line comes from the step before.
 * `opts.tool` makes it a tool the running step called (drawn under that step instead).
 */
export function traceStep(label: string, detail?: string, opts?: { tool?: boolean }): TraceSpan {
  const t = store.getStore();
  const tool = !!opts?.tool;
  if (!t || t.ended || (tool ? t.toolCount >= TRACE_MAX_TOOLS : t.steps >= TRACE_MAX_STEPS)) return NONE;
  if (tool) t.toolCount++;
  else t.steps++;
  const e: TraceEvent = {
    turn: t.turn,
    id: "s" + ++t.seq,
    kind: tool ? "tool" : "step",
    label: clip(label, LABEL_MAX) || "Step",
    state: "running",
    at: Date.now() - t.started,
  };
  const d = clip(detail, DETAIL_MAX);
  if (d) e.detail = d;
  if (tool) {
    const parent = t.open[t.open.length - 1] ?? t.last;
    if (parent) e.under = parent;
  } else {
    if (t.last) e.after = t.last;
    t.last = e.id;
    t.open.push(e.id);
  }
  t.live.set(e.id, e);
  send(t, e);
  return spanOf(t, e);
}

/** A step that is over as soon as it is said (what was read, what was decided): one event, done. */
export function traceMark(label: string, detail?: string, state: TraceState = "done"): void {
  const t = store.getStore();
  if (!t || t.ended || t.steps >= TRACE_MAX_STEPS) return;
  t.steps++;
  const e: TraceEvent = {
    turn: t.turn,
    id: "s" + ++t.seq,
    kind: "step",
    label: clip(label, LABEL_MAX) || "Step",
    state: state === "failed" ? "failed" : "done",
    at: Date.now() - t.started,
    ms: 0,
  };
  const d = clip(detail, DETAIL_MAX);
  if (d) e.detail = d;
  if (t.last) e.after = t.last;
  t.last = e.id;
  send(t, e);
}

/** The reply goes back to the Chat card: the last thing in the box. */
export function traceOutput(detail: string): void {
  const t = store.getStore();
  if (!t || t.ended) return;
  // Steps still open are part of what came before the answer went out.
  for (const id of [...t.open]) {
    const e = t.live.get(id);
    if (e && e.kind !== "model") finish(t, e, "done");
  }
  const e: TraceEvent = {
    turn: t.turn,
    id: "out",
    kind: "output",
    label: "Sent to chat",
    detail: clip(detail, DETAIL_MAX),
    state: "done",
    at: Date.now() - t.started,
    ms: 0,
  };
  if (t.last) e.after = t.last;
  t.last = e.id;
  send(t, e);
}

// ── Model calls ──────────────────────────────────────────────────────────────

const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|[a-z0-9-]+\.local|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})$/i;

const PROVIDERS: Array<[RegExp, string]> = [
  [/(^|\.)nousresearch\.com$/i, "Nous Research"],
  [/(^|\.)openrouter\.ai$/i, "OpenRouter"],
  [/(^|\.)openai\.com$/i, "OpenAI"],
  [/(^|\.)anthropic\.com$/i, "Anthropic"],
  [/(^|\.)x\.ai$/i, "xAI"],
  [/(^|\.)googleapis\.com$/i, "Google"],
  [/(^|\.)ollama\.com$/i, "Ollama Cloud"],
  [/(^|\.)groq\.com$/i, "Groq"],
  [/(^|\.)together\.(ai|xyz)$/i, "Together AI"],
  [/(^|\.)fireworks\.ai$/i, "Fireworks"],
  [/(^|\.)deepseek\.com$/i, "DeepSeek"],
  [/(^|\.)mistral\.ai$/i, "Mistral"],
  [/(^|\.)deepinfra\.com$/i, "DeepInfra"],
  [/(^|\.)cerebras\.ai$/i, "Cerebras"],
  [/(^|\.)azure\.com$/i, "Microsoft Azure"],
  [/(^|\.)amazonaws\.com$/i, "Amazon Bedrock"],
];

/**
 * Who serves a model, from the address the call goes to, and whether that is in the cloud or on
 * this computer (or the person's own network). Only the host is read; the key never is.
 */
export function providerOf(url: string): { provider: string; where: "cloud" | "local" } {
  let host = "";
  let port = "";
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    port = u.port;
  } catch {
    return { provider: "unknown", where: "cloud" };
  }
  if (LOCAL_HOST.test(host)) {
    const known = port === "11434" ? "Ollama" : port === "1234" ? "LM Studio" : "";
    return { provider: known || `a server on ${host}${port ? ":" + port : ""}`, where: "local" };
  }
  for (const [re, name] of PROVIDERS) if (re.test(host)) return { provider: name, where: "cloud" };
  return { provider: host, where: "cloud" };
}

/**
 * A model call starts. Called where the call is made, so every one is seen: the reply, the tool
 * rounds, a look at a picture, a picture being made. Its blue line goes into the step that is
 * running (or, between steps, the last one).
 */
export function traceModel(info: { model: string; url: string; purpose?: string; stream?: boolean }): TraceSpan {
  const t = store.getStore();
  if (!t || t.ended || t.models >= TRACE_MAX_MODELS) return NONE;
  t.models++;
  const where = providerOf(info.url);
  const e: TraceEvent = {
    turn: t.turn,
    id: "m" + ++t.seq,
    kind: "model",
    label: clip(info.model, LABEL_MAX) || "model",
    model: clip(info.model, 120),
    provider: clip(where.provider, 80),
    where: where.where,
    state: "running",
    at: Date.now() - t.started,
  };
  if (info.purpose) e.purpose = clip(info.purpose, 60);
  if (info.stream) e.stream = true;
  const into = t.open[t.open.length - 1] ?? t.last;
  if (into) e.into = into;
  t.live.set(e.id, e);
  send(t, e);
  return spanOf(t, e);
}

/** Thousands with commas, for detail lines ("2,140 chars"). */
export function n(v: number): string {
  return Math.round(v).toLocaleString("en-US");
}

// ── What the board already hears, drawn in the box too ───────────────────────

/** A secret-looking argument is never shown, even to its owner. */
const SECRET_KEY = /pass(word)?|secret|token|api[_-]?key|authorization|cookie|credential|otp|pin\b/i;

/** A tool's arguments in one short line: `query: "weather in Austin" · max: 5`. */
export function argsLine(args: unknown, max = 160): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (SECRET_KEY.test(k)) { parts.push(`${k}: (hidden)`); continue; }
    if (v == null || v === "") continue;
    const val = typeof v === "string" ? `“${clip(v, 70)}”` : typeof v === "number" || typeof v === "boolean" ? String(v)
      : Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : "{…}";
    parts.push(`${k}: ${val}`);
    if (parts.join(" · ").length > max) break;
  }
  return clip(parts.join(" · "), max);
}

/**
 * A tool the model called (chat.nitro.ts hears every one through onTool): drawn under the step that
 * called it, with what it was given, and closed with how long it took.
 */
export function traceTool(e: { name: string; state: "running" | "done" | "failed"; ms?: number; detail?: string }): void {
  const t = store.getStore();
  if (!t || t.ended || !e?.name) return;
  const name = clip(e.name, 60);
  const list = t.tools.get(name) ?? [];
  if (e.state === "running") {
    const span = traceStep(toolLabel(name), e.detail ? `${name} · ${e.detail}` : name, { tool: true });
    list.push(span);
    t.tools.set(name, list);
    return;
  }
  const span = list.shift();
  if (!span) return;
  // How long it took is the span's own clock (the box shows it); a failure says so in words.
  if (e.state === "failed") span.fail(`${name} did not work`);
  else span.done();
}

/** A tool's name in words. Unknown ones keep their own name with the underscores read as spaces. */
export function toolLabel(name: string): string {
  const known: Record<string, string> = {
    web_search: "Search the web",
    read_web_page: "Read a web page",
    use_browser: "Use the browser",
    render_document: "Write a document",
    render_sheet: "Make a spreadsheet",
    generate_music: "Make music",
    generate_video: "Make a video",
    draw_board: "Draw a diagram",
    ask_bzilla: "Ask BeeZilla",
    ask_agent: "Ask another agent",
    make_agent: "Make an agent",
    use_the_hive: "The Hive",
    schedule_job: "Schedule a job",
    remember: "Remember",
    calc: "Calculate",
  };
  return known[name] ?? (name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) || "Tool");
}

/**
 * The board's own live steps (agent.md, the board, a memory, a maker at work, a browser job, a
 * file made) are also steps in the box. Tools are left to traceTool, so nothing is drawn twice.
 */
export function traceFlow(f: { kind?: string; id?: string; title?: string; detail?: string; state?: string; contentType?: string }): void {
  const t = store.getStore();
  if (!t || t.ended || !f || !f.id) return;
  const id = String(f.id);
  const kind = String(f.kind || "");
  const title = clip(f.title, LABEL_MAX);
  const detail = clip(f.detail, DETAIL_MAX);
  if (/^(tool|talk):/.test(id)) return;
  if (kind === "agent") {
    if (t.once.has("agent")) return;
    t.once.add("agent");
    traceMark("Load agent.md", detail ? `${title || "agent.md"} · ${detail}` : `${title || "agent.md"}: who BeeZilla is and how it works`);
    return;
  }
  if (id === "board") {
    if (t.once.has("board")) return;
    t.once.add("board");
    traceMark("Read your board", detail || "The cards and lines on your Idea Board");
    return;
  }
  if (kind === "memory") {
    traceMark(title || "Memory", detail);
    return;
  }
  if (kind === "output") {
    if (t.once.has("out:" + id)) return;
    t.once.add("out:" + id);
    // Say only what happened: a video or a 3D model comes back later ("running": it has been started),
    // and one that could not be started was not made.
    if (f.state === "failed") traceMark(`${title || "A file"} was not made`, detail, "failed");
    else traceMark(`${f.state === "running" ? "Started" : "Made"} ${title || "a file"}`, clip(f.contentType, 80));
    return;
  }
  // A browser job: the job is one step, and each thing it does is drawn under it in turn.
  if (/^browser:/.test(id)) {
    let job = t.flows.get(id);
    if (!job) {
      job = traceStep(title || "Use the browser", "BeeZilla's own browser does the job");
      t.flows.set(id, job);
    }
    const prev = t.browserAct.get(id);
    if (f.state === "running" && detail) {
      if (prev) prev.done();
      t.browserAct.set(id, traceStep(detail.slice(0, LABEL_MAX), detail, { tool: true }));
    } else if (f.state === "done" || f.state === "failed") {
      if (prev) { if (f.state === "failed") prev.fail(detail); else prev.done(); }
      t.browserAct.delete(id);
      if (f.state === "failed") job.fail(detail || "The browser job did not finish");
      else job.done(detail || undefined);
      t.flows.delete(id);
    }
    return;
  }
  // A maker or another skill at work (the picture maker, music, video, 3D, animation).
  const span = t.flows.get(id);
  if (f.state === "running") {
    if (!span) { t.flows.set(id, traceStep(title || "Work", detail)); return; }
    if (detail) span.note(detail);
    return;
  }
  if (!span) {
    traceMark(title || "Work", detail, f.state === "failed" ? "failed" : "done");
    return;
  }
  if (f.state === "failed") span.fail(detail || undefined);
  else span.done(detail || undefined);
  t.flows.delete(id);
}

/**
 * A tool that already ran (the web pre-pass reports its calls when it is done): drawn under the
 * running step with the time it really took.
 */
export function traceToolAfter(name: string, detail: string, ok: boolean, ms?: number): void {
  const t = store.getStore();
  if (!t || t.ended || t.toolCount >= TRACE_MAX_TOOLS) return;
  t.toolCount++;
  const took = typeof ms === "number" && ms > 0 ? Math.round(ms) : 0;
  const parent = t.open[t.open.length - 1] ?? t.last;
  const e: TraceEvent = {
    turn: t.turn,
    id: "s" + ++t.seq,
    kind: "tool",
    label: toolLabel(clip(name, 60)),
    state: ok ? "done" : "failed",
    at: Math.max(0, Date.now() - t.started - took),
    ms: took,
  };
  const d = clip(detail, DETAIL_MAX);
  if (d) e.detail = d;
  if (parent) e.under = parent;
  send(t, e);
}
