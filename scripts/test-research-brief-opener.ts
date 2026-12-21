#!/usr/bin/env node
/**
 * #791 — the research-brief OPENER asks instead of writing, and the check bites.
 *
 * The live defect: on the opener turn (a fresh work item, no discovery answers
 * yet) the model wrote a placeholder brief 3 times in 8 tries on beezilla.net
 * instead of asking the first discovery question. The guards that existed were
 * prompt-side only — interviewPending in server.ts leaves the competing go note
 * out and the interview block says "do not write the brief"; nothing looked at
 * the reply. scripts/test-research-brief-http.mjs says so itself ("the stand-in
 * always asks, so a check on the REPLY cannot catch this — only the prompt can")
 * and is not in test:ci.
 *
 * So the stand-in model here does the WRONG thing on purpose: it answers the
 * opener with a finished-looking brief, exactly the shape the live model
 * produced. A build that relies on the prompt alone hands that text straight
 * back as the reply — which is the red state this test exists to catch. The
 * branch under test enforces the interview in code: the reply is the recipe's
 * own discovery questions, and the turn delivers no draft, no document and no
 * job artifact.
 *
 * It then walks the rest of the journey with an OBEDIENT stand-in, so the fix
 * cannot have been bought by refusing to write at all: once the answers are in,
 * "Draft the brief now." still materialises the document.
 *
 *   npx tsx scripts/test-research-brief-opener.ts   (after `npm run build`)
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { RESEARCH_DISCOVERY } from "../src/lib/buzzy/researchBrief";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IDS = RESEARCH_DISCOVERY.map((q) => q.id);
const PROMPTS = RESEARCH_DISCOVERY.map((q) => q.prompt);
const VAGUE_OPENER = "Hi, I'd like a research brief please.";
/** The misbehaviour, in the live model's own shape: a titled, sectioned brief
 *  with an assumed audience and a "this is a draft" trailer. */
const WRITTEN_BRIEF = [
  "SKYX ceiling-fixture safety — one screen",
  "",
  "Set: what the ceiling fixture needs, checked before every fit-out.",
  "",
  "This is a draft — nothing has been sent.",
].join("\n");
/** The behaviour the interview asks for, used once discovery is answered. */
const QUESTION_REPLY = "Happy to. What should the brief be about, in one sentence — and who is going to check it?";
const ANSWERS: Record<string, string> = {
  topic: "SKYX ceiling-fixture safety",
  audience: "our install team",
  depth: "one screen",
  form: "a document to keep",
};
const ANSWER_MESSAGE = [
  "It's about SKYX ceiling-fixture safety.",
  "Our install team will read it before a fit-out.",
  "One screen is enough.",
  "A document to keep, please.",
].join(" ");

interface SeenPrompt {
  kind: string;
  system: string;
  user: string;
}
interface ApiResult {
  status: number;
  json: any;
  text: string;
}

let BASE = "";
let MAIL_LOG = "";
let STUB = "";
let child: ChildProcess | null = null;
let stub: Server | null = null;
let mailDir: string | null = null;
let serverLog = "";
const seenPrompts: SeenPrompt[] = [];
let extractOverride: Record<string, string> | null = null;
let replyOverride: string | null = null;

function startStub(port: number): Promise<Server> {
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      if ((req.url || "").endsWith("/last")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(seenPrompts.slice(-12)));
        return;
      }
      if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
        res.writeHead(404, { "content-type": "application/json" }).end("{}");
        return;
      }
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        let body: any = {};
        try { body = JSON.parse(raw); } catch { body = {}; }
        const system = (body.messages || []).filter((m: any) => m.role === "system")
          .map((m: any) => String(m.content || "")).join("\n");
        const user = String([...(body.messages || [])].reverse()
          .find((m: any) => m.role === "user")?.content || "");
        if (/Extract these four facts/.test(system)) {
          seenPrompts.push({ kind: "extract", system, user: user.slice(0, 300) });
          const out = { challenge: null, difficulties: null, who_involved: null, end_goal: null,
            ...(extractOverride ?? Object.fromEntries(IDS.map((id) => [id, null]))) };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(out) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
          return;
        }
        seenPrompts.push({ kind: body.stream ? "reply-stream" : "reply", system, user: user.slice(0, 300) });
        // The opener's default is the failure mode: a written brief.
        const replyText = replyOverride ?? WRITTEN_BRIEF;
        if (body.stream) return streamReply(res, replyText);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: replyText.length, total_tokens: 20 + replyText.length } }));
      });
    });
    srv.listen(port, "127.0.0.1", () => done(srv));
  });
}
function streamReply(res: any, replyText: string) {
  const base = { id: "stand-in", model: "stand-in", object: "chat.completion.chunk" };
  const plane = String.fromCharCode(10, 10);
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (let at = 0; at < replyText.length; at += 400) {
    const chunk = { ...base, choices: [{ index: 0, delta: { content: replyText.slice(at, at + 400) }, finish_reason: null }] };
    res.write("data: " + JSON.stringify(chunk) + plane);
  }
  const stop = { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
  res.write("data: " + JSON.stringify(stop) + plane);
  res.write("data: END" + plane);
  res.end();
}
async function freePort(): Promise<number> {
  const srv = createNetServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const { port } = srv.address() as { port: number };
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}
function ensurePgliteAssets() {
  const libs = join(ROOT, ".output", "server", "_libs");
  const src = join(ROOT, "node_modules", "@electric-sql", "pglite", "dist");
  for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    const dest = join(libs, f);
    if (!existsSync(dest) && existsSync(join(src, f))) copyFileSync(join(src, f), dest);
  }
}
async function boot() {
  if (!existsSync(SERVER_ENTRY)) {
    console.error("FAIL  no built server at " + SERVER_ENTRY + " — run: npm run build");
    process.exit(2);
  }
  ensurePgliteAssets();
  const stubPort = await freePort();
  stub = await startStub(stubPort);
  STUB = "http://127.0.0.1:" + stubPort;
  mailDir = mkdtempSync(join(tmpdir(), "bz-rbrief-opener-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = "http://127.0.0.1:" + port;
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST", "DATABASE_URL"]) delete env[k];
  child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...env,
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      AGENT_RELAY_DEV_MAIL: "1",
      AGENT_RELAY_MAIL_LOG_DIR: mailDir,
      BETTER_AUTH_URL: BASE,
      BETTER_AUTH_TRUSTED_ORIGINS: BASE,
      BZ_CHAT_BASE_URL: STUB,
      BZ_CHAT_KEY: "stand-in",
      BZ_CHAT_MODEL: "stand-in",
      BZ_EXTRACT_MODEL: "stand-in",
    } as NodeJS.ProcessEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (c: Buffer) => { serverLog = (serverLog + c.toString()).slice(-8000); };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(BASE + "/", { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  const tail = serverLog.trim().split("\n").slice(-20).join("\n");
  console.error("FAIL  server never became healthy on " + BASE + (child.exitCode !== null ? " (exited " + child.exitCode + ")" : "") + (tail ? "\n------ server output ------ \n" + tail + "\n---------------------------" : ""));
  await stop();
  process.exit(3);
}
async function stop() {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(250);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  child = null;
  if (stub) { stub.close(); stub = null; }
  if (mailDir) { rmSync(mailDir, { recursive: true, force: true }); mailDir = null; }
}
process.on("exit", () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});
let failures = 0;
let passed = 0;
function check(name: string, cond: unknown, detail = "") {
  if (cond) { passed++; console.log("PASS  " + name); return; }
  failures++;
  console.log("FAIL  " + name + (detail ? "  — " + detail : ""));
}
async function readMailUrl(email: string): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === email) {
            const url = mail.actionUrl || (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
      }
    }
    await sleep(500);
  }
  throw new Error("no magic-link mail for " + email);
}
async function signIn(email: string): Promise<string> {
  const deadline = Date.now() + 5_000;
  let res: Response;
  for (;;) {
    res = await fetch(BASE + "/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email, callbackURL: "/" }),
    });
    if (res.ok) break;
    const body = await res.text();
    const settling = [404, 405, 429, 502, 503].includes(res.status) && !/INVALID_ORIGIN/i.test(body);
    if (!settling || Date.now() >= deadline) throw new Error("magic-link request failed " + res.status + ": " + body.slice(0, 160));
    await sleep(250);
  }
  const url = await readMailUrl(email);
  const vres = await fetch(url, { redirect: "manual" });
  const setCookies = vres.headers.getSetCookie?.() ?? [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) throw new Error("no session cookie from verify (" + vres.status + ")");
  return cookie;
}
async function api(cookie: string, method: string, path: string, body?: unknown): Promise<ApiResult> {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* binary/empty body */ }
  return { status: res.status, json, text };
}
function replyPrompts(): string[] {
  return seenPrompts.filter((p) => String(p.kind).startsWith("reply")).map((p) => p.system);
}
async function readSse(cookie: string, payload: unknown): Promise<{ status: number; contentType: string; done: any; textChars: number }> {
  const res = await fetch(BASE + "/api/buzzy/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify(payload),
  });
  const contentType = res.headers.get("content-type") || "";
  let done: any = null;
  let textChars = 0;
  const raw = await res.text();
  for (const block of raw.split("\n\n")) {
    const ev = /^event: (\S+)\ndata: ([\s\S]*)$/.exec(block.trim());
    if (!ev) continue;
    if (ev[1] === "done") { try { done = JSON.parse(ev[2]); } catch { done = null; } }
    if (ev[1] === "text") { try { textChars += (JSON.parse(ev[2]).t || "").length; } catch { /* partial */ } }
  }
  return { status: res.status, contentType, done, textChars };
}
/** The opener's ask, in the shape the reply guard owes: the first unanswered
 *  question, named. Matched on the prompt's own words minus the question mark,
 *  so a re-wrapped or re-punctuated ask still counts. */
function asksTopicQuestion(text: string): boolean {
  const first = PROMPTS[0].replace(/[?]+$/, "");
  return String(text).toLowerCase().includes(first.toLowerCase());
}

async function suite() {
  const run = "rbo" + Date.now().toString(36);
  const email = "bz-rbrief-opener-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookie = await signIn(email);
  check("sign-in via magic link", Boolean(cookie));

  // ── the opener, with a stand-in that writes instead of asking ────────────
  let r = await api(cookie, "POST", "/api/buzzy/recipes/research-brief/start", {});
  const jobId = r.json?.job?.id;
  check("recipe start -> 201 with a work item", r.status === 201 && Boolean(jobId), r.text.slice(0, 200));
  check("the work item still owes all four discovery answers",
    JSON.stringify((r.json?.discovery ?? []).map((q: any) => q.id)) === JSON.stringify(IDS),
    JSON.stringify(r.json?.discovery));

  seenPrompts.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: VAGUE_OPENER, model: "stand-in" });
  const opener = r.json ?? {};
  check("the opener gets a reply", r.status === 200 && opener.ok === true && typeof opener.reply === "string",
    r.text.slice(0, 300));
  // ── the pin: the REPLY, not the prompt ──────────────────────────────────
  // On an unguarded build the stand-in's brief comes straight back as the
  // answer; this is the live failure (3 openers in 8) and the assertion that
  // has to be red without the code, green with it.
  check("the opener's REPLY raises the first discovery question", asksTopicQuestion(opener.reply ?? ""),
    JSON.stringify(String(opener.reply ?? "").slice(0, 200)));
  check("the opener's REPLY is not the brief the model wrote",
    !String(opener.reply ?? "").includes("SKYX ceiling-fixture safety — one screen"),
    JSON.stringify(String(opener.reply ?? "").slice(0, 200)));
  check("the opener's REPLY makes no delivery claim", !/nothing has been sent|this is a draft/i.test(String(opener.reply ?? "")),
    JSON.stringify(String(opener.reply ?? "").slice(0, 200)));
  check("the opener hands back no document", opener.document === undefined || opener.document === null,
    JSON.stringify(opener.document));
  check("the opener is not presented as a draft", opener.draft !== true, JSON.stringify({ draft: opener.draft }));
  check("the opener hands back no draft text", opener.draftText === undefined || opener.draftText === null,
    JSON.stringify(opener.draftText));
  // The prompt side of the same turn still stands (this is what the prompt
  // tests pin); it is repeated here so one script covers both halves.
  const openerPrompt = replyPrompts().join("\n");
  check("the opener's prompt still names the research brief journey",
    /This work item is the research brief/.test(openerPrompt), openerPrompt.slice(0, 300));
  check("the opener's prompt still says not to write the brief yet",
    /do not write the brief/i.test(openerPrompt), openerPrompt.slice(0, 500));

  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobId);
  const afterOpener = r.json?.job ?? {};
  check("no draft landed on the work item",
    !String(((afterOpener.data ?? {}).draft ?? "")).trim(), JSON.stringify(afterOpener.data?.draft));
  check("no artifact landed on the work item", !(afterOpener.data ?? {}).artifact,
    JSON.stringify((afterOpener.data ?? {}).artifact));
  check("the work item is not in a draft-ready state", !/draft ready/i.test(String(afterOpener.status ?? "")),
    String(afterOpener.status));

  // ── the same opener on the STREAMED lane (the Talk page's) ───────────────
  // Live QA ran in the UI, so the lane that failed is this one: the SSE `done`
  // payload is what the bubble settles on.
  r = await api(cookie, "POST", "/api/buzzy/recipes/research-brief/start", {});
  const streamJobId = r.json?.job?.id;
  check("stream pass: recipe start -> 201 with a work item", r.status === 201 && Boolean(streamJobId), r.text.slice(0, 200));
  const sse = await readSse(cookie, { jobId: streamJobId, message: VAGUE_OPENER, model: "stand-in", stream: true });
  check("stream pass: the opener opens an SSE stream",
    sse.status === 200 && /text\/event-stream/.test(sse.contentType), sse.status + " " + sse.contentType);
  check("stream pass: the done event's REPLY raises the first discovery question",
    asksTopicQuestion(sse.done?.reply ?? ""), JSON.stringify(String(sse.done?.reply ?? "").slice(0, 200)));
  check("stream pass: the done event's REPLY is not the brief the model wrote",
    !String(sse.done?.reply ?? "").includes("SKYX ceiling-fixture safety — one screen"),
    JSON.stringify(String(sse.done?.reply ?? "").slice(0, 200)));
  check("stream pass: the done event hands back no document",
    sse.done?.document === undefined || sse.done?.document === null, JSON.stringify(sse.done?.document));
  check("stream pass: the done event is not presented as a draft", sse.done?.draft !== true,
    JSON.stringify({ draft: sse.done?.draft }));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + streamJobId);
  const streamJob = r.json?.job ?? {};
  check("stream pass: no draft landed on the work item",
    !String(((streamJob.data ?? {}).draft ?? "")).trim(), JSON.stringify(streamJob.data?.draft));

  // ── and the fix must not cost the delivery later ─────────────────────────
  // The identical brief prose, once the answers are in, is the deliverable the
  // journey exists for. If enforcing the opener had shut the gate for good,
  // this pass is green on main and red here.
  extractOverride = { ...ANSWERS };
  replyOverride = QUESTION_REPLY;
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: ANSWER_MESSAGE, model: "stand-in" });
  check("the answers turn gets a reply", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobId);
  const saved = ((r.json?.job ?? {}).data ?? {}).discovery ?? {};
  check("the four answers persisted on the work item",
    IDS.every((id) => typeof saved[id] === "string" && saved[id].length > 0), JSON.stringify(saved));

  extractOverride = null;
  replyOverride = WRITTEN_BRIEF;
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: "Draft the brief now.", execute: true, model: "stand-in" });
  const turn = r.json ?? {};
  check("the draft turn returns a reply", r.status === 200 && turn.ok === true && typeof turn.reply === "string",
    r.text.slice(0, 300));
  check("the draft turn still delivers the document",
    Boolean(turn.document && /^doc_/.test(turn.document.documentId || "") && /\/api\/buzzy\/documents\//.test(turn.document.downloadUrl || "")),
    JSON.stringify(turn.document));
  check("the draft turn is presented as a draft", turn.draft === true, JSON.stringify({ draft: turn.draft }));
  if (turn.document?.downloadUrl) {
    const docRes = await fetch(BASE + turn.document.downloadUrl, { headers: { origin: BASE, cookie } });
    check("the delivered document URL resolves (no 404)", docRes.status === 200,
      docRes.status + " for " + turn.document.downloadUrl);
  } else {
    check("the delivered document URL resolves (no 404)", false, "no document on the draft turn");
  }
}

try {
  await boot();
  await suite();
  await stop();
  console.log(failures === 0 ? "ok — " + passed + " checks" : failures + " FAILED (" + passed + " passed)");
  process.exit(failures === 0 ? 0 : 1);
} catch (err: any) {
  console.error("FAIL  " + (err && err.stack ? err.stack : err));
  await stop();
  process.exit(1);
}
