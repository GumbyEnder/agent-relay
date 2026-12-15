#!/usr/bin/env node
/**
 * #764 (room 16484) — the research-brief journey asks its discovery questions,
 * hermetically.
 *
 * The live defect: research-brief shipped with discovery ids (starters.ts
 * discoveryFor) but no per-journey interview block and no recipe in the
 * journeyRecipe chain, so "Hi, I'd like a research brief please." produced a
 * finished .docx with an assumed audience — twice — instead of the four
 * questions. Every other journey (reminder, proposal, handover, quote) asks
 * its own questions on a vague opener; this pins that research-brief does
 * too, and that the journey still drafts once the answers are in.
 *
 * Boots the BUILT server against an in-process stand-in model (no key, no
 * network, no spend) and walks:
 *
 *   start (recipe door, no answers) → vague opener: the four questions reach
 *   the model, no document is written, no draft lands on the job → answers:
 *   discovery persists under the four ids → draft turn: the document comes,
 *   and the prompt now carries the journey guidance and the answered list.
 *
 * Usage: node scripts/test-research-brief-http.mjs   (after `npm run build`)
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IDS = ["topic", "audience", "depth", "form"];
const PROMPTS = [
  "What should the brief be about, in one sentence?",
  "Who is reading it, and what will they do with it?",
  "One screen, or a proper read — and anything that must be in it?",
  "Do you want a document to keep, or a handful of board cards?",
];

const VAGUE_OPENER = "Hi, I'd like a research brief please.";
// The stand-in replies as a model that obeys the interview instruction: it
// asks. If the fix is missing the prompt never says to ask, but the reply is
// canned either way — the assertions that bite are on the PROMPT and on what
// the turn did NOT deliver (no document, no draft row).
const QUESTION_REPLY = "Happy to. What should the brief be about, in one sentence — and who is going to check it?";
const ANSWERS = {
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
const BRIEF_REPLY = [
  "SKYX ceiling-fixture safety — one screen",
  "",
  "Set: what the ceiling fixture needs, checked before every fit-out.",
  "",
  "This is a draft — nothing has been sent.",
].join("\n");

let BASE = "";
let MAIL_LOG = "";
let STUB = "";
let child = null;
let stub = null;
let mailDir = null;
let serverLog = "";
const seenPrompts = [];
let extractOverride = null;
let replyOverride = null;

function startStub(port) {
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
        let body = {};
        try { body = JSON.parse(raw); } catch { body = {}; }
        const system = (body.messages || []).filter((m) => m.role === "system")
          .map((m) => String(m.content || "")).join("\n");
        const user = String([...(body.messages || [])].reverse()
          .find((m) => m.role === "user")?.content || "");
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
        const replyText = replyOverride ?? QUESTION_REPLY;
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
function streamReply(res, replyText) {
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
async function freePort() {
  const srv = createNetServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-rbrief-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = "http://127.0.0.1:" + port;
  const env = { ...process.env };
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
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (c) => { serverLog = (serverLog + c.toString()).slice(-8000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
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
function check(name, cond, detail = "") {
  if (cond) { passed++; console.log("PASS  " + name); return; }
  failures++;
  console.log("FAIL  " + name + (detail ? "  — " + detail : ""));
}
async function readMailUrl(email) {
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
async function signIn(email) {
  const deadline = Date.now() + 5_000;
  let res;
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
async function api(cookie, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary/empty body */ }
  return { status: res.status, json, text };
}
function replyPrompts() {
  return seenPrompts.filter((p) => String(p.kind).startsWith("reply")).map((p) => p.system);
}

async function suite() {
  const run = "rb" + Date.now().toString(36);
  const email = "bz-rbrief-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookie = await signIn(email);
  check("sign-in via magic link", Boolean(cookie));

  // ── the journey starts through the recipe door with no answers yet ────────
  let r = await api(cookie, "GET", "/api/buzzy/recipes");
  const listed = (r.json?.recipes ?? []).find((x) => x.id === "research-brief");
  check("GET /api/buzzy/recipes lists research-brief configured:true",
    r.status === 200 && listed?.configured === true && listed?.playbook === "research",
    r.text.slice(0, 300));
  r = await api(cookie, "POST", "/api/buzzy/recipes/research-brief/start", {});
  const jobId = r.json?.job?.id;
  check("recipe start -> 201 with a work item", r.status === 201 && Boolean(jobId), r.text.slice(0, 200));
  check("start returns the four discovery questions in order",
    JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    JSON.stringify(r.json?.discovery));
  check("start names the first question and the boundary",
    /what should the brief be about/i.test(r.json?.firstQuestion ?? "") && /never invents a url/i.test(r.json?.boundary ?? ""),
    JSON.stringify({ q: r.json?.firstQuestion, b: r.json?.boundary }));

  // ── the vague opener: the interview reaches the model, nothing is made ────
  seenPrompts.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: VAGUE_OPENER, model: "stand-in" });
  const opener = r.json ?? {};
  check("the vague opener gets a reply", r.status === 200 && opener.ok === true && typeof opener.reply === "string",
    r.text.slice(0, 300));
  const openerPrompt = replyPrompts().join("\n");
  check("the opener's prompt names the research brief journey",
    /This work item is the research brief/.test(openerPrompt), openerPrompt.slice(0, 300));
  let at = -1;
  const inOrder = PROMPTS.every((p) => {
    const found = openerPrompt.indexOf(p);
    if (found === -1 || found < at) return false;
    at = found;
    return true;
  });
  check("the opener's prompt asks the four discovery questions in order", inOrder,
    JSON.stringify(PROMPTS.map((p) => openerPrompt.includes(p))));
  check("the opener's prompt says not to write the brief yet",
    /do not write the brief/i.test(openerPrompt), openerPrompt.slice(0, 500));
  // #764 (room 16555): the interview block competes with the default go's
  // turnNote ("do what they asked now — no questions"), and live lost that
  // fight 3 openers in 8 — a placeholder brief instead of the questions. The
  // gate in server.ts (interviewPending) leaves the note out while discovery
  // is unanswered, so its signatures must be ABSENT here. The stand-in always
  // asks, so a check on the REPLY cannot catch this — only the prompt can.
  check("the opener's prompt carries no go note (no \"do what they asked now\")",
    !/do what they asked now/i.test(openerPrompt), openerPrompt.slice(0, 500));
  check("the opener's prompt carries no \"no questions\" instruction",
    !/no questions, no plan to approve/i.test(openerPrompt), openerPrompt.slice(0, 500));
  check("the opener's prompt carries no go-turn assumptions rule",
    !/end your reply with a short list under the heading/i.test(openerPrompt), openerPrompt.slice(0, 500));
  check("the opener's prompt carries no already-answered list",
    !/Already answered \(do not ask again\)/.test(openerPrompt), openerPrompt.slice(0, 500));
  check("the opener writes no document", opener.document === undefined || opener.document === null,
    JSON.stringify(opener.document));
  check("the opener is not presented as a draft", opener.draft !== true, JSON.stringify({ draft: opener.draft }));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobId);
  const afterOpener = r.json?.job ?? {};
  check("no draft landed on the work item", !((afterOpener.data ?? {}).draft ?? "").trim?.(),
    JSON.stringify(afterOpener.data?.draft));
  check("the opener persisted no discovery answer",
    IDS.every((id) => !(afterOpener.data ?? {}).discovery?.[id]),
    JSON.stringify(afterOpener.data?.discovery));
  check("the opener's extraction asked the journey's ids",
    seenPrompts.some((p) => p.kind === "extract" && IDS.every((id) => p.system.includes(id))));

  // ── the answers turn: discovery persists under the four ids ──────────────
  extractOverride = { ...ANSWERS };
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: ANSWER_MESSAGE, model: "stand-in" });
  check("the answers turn gets a reply", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobId);
  const saved = ((r.json?.job ?? {}).data ?? {}).discovery ?? {};
  check("the four answers persisted on the work item",
    IDS.every((id) => typeof saved[id] === "string" && saved[id].length > 0), JSON.stringify(saved));

  // ── the draft turn: the journey still delivers once discovery is in ──────
  extractOverride = null;
  replyOverride = BRIEF_REPLY;
  seenPrompts.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: "Draft the brief now.", execute: true, model: "stand-in" });
  const turn = r.json ?? {};
  check("the draft turn returns a reply", r.status === 200 && turn.ok === true && typeof turn.reply === "string",
    r.text.slice(0, 300));
  const draftPrompt = replyPrompts().join("\n");
  check("the draft turn's prompt carries the journey guidance",
    /Research brief/.test(draftPrompt) && /Never invents a URL/.test(draftPrompt),
    draftPrompt.slice(0, 400));
  check("the draft turn's prompt lists the answered questions instead of re-asking",
    /Already answered \(do not ask again\)/.test(draftPrompt) && /topic: SKYX ceiling-fixture safety/.test(draftPrompt),
    draftPrompt.slice(0, 600));
  const doc = turn.document;
  check("the draft turn delivers the document",
    Boolean(doc && /^doc_/.test(doc.documentId || "") && /\/api\/buzzy\/documents\//.test(doc.downloadUrl || "")),
    JSON.stringify(doc));
  check("the draft turn is presented as a draft", turn.draft === true, JSON.stringify({ draft: turn.draft }));

  // ── the STREAMED draft pass: the UI lane must persist the same draft ────
  // #764 (room 16555): on one UI run "Draft the brief now." wrote brief text
  // in chat but saved no draft and no document (the doc URL 404'd). The
  // non-streamed pass above proves the buffered lane persists; this pass runs
  // the same journey with stream:true — the Talk page's lane — and checks the
  // SSE `done` payload, the job row, and that the delivered document URL
  // actually resolves (the 404 the live UI hit).
  r = await api(cookie, "POST", "/api/buzzy/recipes/research-brief/start", {});
  const streamJobId = r.json?.job?.id;
  check("stream pass: recipe start -> 201 with a work item", r.status === 201 && Boolean(streamJobId), r.text.slice(0, 200));
  extractOverride = { ...ANSWERS };
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId: streamJobId, message: ANSWER_MESSAGE, model: "stand-in" });
  check("stream pass: the answers turn gets a reply", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));
  extractOverride = null;
  replyOverride = BRIEF_REPLY;
  seenPrompts.length = 0;
  const sres = await fetch(BASE + "/api/buzzy/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ jobId: streamJobId, message: "Draft the brief now.", execute: true, model: "stand-in", stream: true }),
  });
  check("stream pass: the streamed draft turn opens an SSE stream",
    sres.status === 200 && /text\/event-stream/.test(sres.headers.get("content-type") || ""),
    sres.status + " " + (sres.headers.get("content-type") || ""));
  let doneEvent = null;
  let textChars = 0;
  {
    const raw = await sres.text();
    for (const block of raw.split("\n\n")) {
      const ev = /^event: (\S+)\ndata: ([\s\S]*)$/.exec(block.trim());
      if (!ev) continue;
      if (ev[1] === "done") { try { doneEvent = JSON.parse(ev[2]); } catch { doneEvent = null; } }
      if (ev[1] === "text") { try { textChars += (JSON.parse(ev[2]).t || "").length; } catch { /* partial */ } }
    }
  }
  check("stream pass: the done event carries the streamed turn's reply",
    typeof doneEvent?.reply === "string" && doneEvent.reply.length > 0,
    JSON.stringify({ replyLen: doneEvent?.reply?.length ?? 0, done: Boolean(doneEvent) }));
  const sdoc = doneEvent?.document;
  check("stream pass: the done event carries the document",
    Boolean(sdoc && /^doc_/.test(sdoc.documentId || "") && /\/api\/buzzy\/documents\//.test(sdoc.downloadUrl || "")),
    JSON.stringify(sdoc));
  check("stream pass: the done event is presented as a draft", doneEvent?.draft === true,
    JSON.stringify({ draft: doneEvent?.draft }));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + streamJobId);
  const streamJob = r.json?.job ?? {};
  check("stream pass: the draft persisted on the work item",
    Boolean(((streamJob.data ?? {}).draft ?? "").trim?.()), JSON.stringify(streamJob.data?.draft?.slice?.(0, 120)));
  if (sdoc?.downloadUrl) {
    const docRes = await fetch(BASE + sdoc.downloadUrl, { headers: { origin: BASE, cookie } });
    check("stream pass: the delivered document URL resolves (no 404)", docRes.status === 200,
      docRes.status + " for " + sdoc.downloadUrl);
  } else {
    check("stream pass: the delivered document URL resolves (no 404)", false, "no document on the done event");
  }

  // ── the TYPED draft pass: the words alone must open the gate ────────────
  // #764 (room 16555): the Talk page's typed lane only sets `execute` from
  // the Do-it button, so a person who TYPES "Draft the brief now." sends no
  // execute flag. The pin above proved the streamed lane with execute:true;
  // this pass proves the words alone deliver: without the "brief" noun in
  // isDraftRequest's list the gate stayed shut, the reply streamed as prose,
  // and no draft, no document landed on the work item (live: doc 404).
  // This pass is UI-shaped in full: a session, an attempt id, a timezone —
  // everything the typed lane sends EXCEPT execute.
  r = await api(cookie, "POST", "/api/buzzy/recipes/research-brief/start", {});
  const typedJobId = r.json?.job?.id;
  check("typed pass: recipe start -> 201 with a work item", r.status === 201 && Boolean(typedJobId), r.text.slice(0, 200));
  r = await api(cookie, "POST", "/api/buzzy/sessions", { fresh: true });
  const typedSessionId = r.json?.session?.id;
  check("typed pass: a session is minted for the conversation", r.status === 201 && Boolean(typedSessionId), r.text.slice(0, 200));
  extractOverride = { ...ANSWERS };
  r = await api(cookie, "POST", "/api/buzzy/chat", { jobId: typedJobId, sessionId: typedSessionId, message: ANSWER_MESSAGE, model: "stand-in" });
  check("typed pass: the answers turn gets a reply", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));
  extractOverride = null;
  replyOverride = BRIEF_REPLY;
  const tres = await fetch(BASE + "/api/buzzy/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({
      jobId: typedJobId,
      sessionId: typedSessionId,
      message: "Draft the brief now.",
      model: "stand-in",
      stream: true,
      attemptId: "att_typed_probe_1",
      timeZone: "America/New_York",
    }),
  });
  check("typed pass: the execute-less draft turn opens an SSE stream",
    tres.status === 200 && /text\/event-stream/.test(tres.headers.get("content-type") || ""),
    tres.status + " " + (tres.headers.get("content-type") || ""));
  const t = await (async () => {
    const raw = await tres.text();
    let done = null;
    for (const block of raw.split("\n\n")) {
      const ev = /^event: (\S+)\ndata: ([\s\S]*)$/.exec(block.trim());
      if (ev && ev[1] === "done") { try { done = JSON.parse(ev[2]); } catch { done = null; } }
    }
    return { done };
  })();
  check("typed pass: the done event carries the document",
    Boolean(t.done?.document && /^doc_/.test(t.done.document.documentId || "")),
    JSON.stringify(t.done?.document ?? null));
  check("typed pass: the done event is presented as a draft", t.done?.draft === true,
    JSON.stringify({ draft: t.done?.draft }));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + typedJobId);
  const typedJob = r.json?.job ?? {};
  check("typed pass: the draft persisted on the work item (words alone, no execute)",
    Boolean(((typedJob.data ?? {}).draft ?? "").trim?.()), JSON.stringify(typedJob.data?.draft?.slice?.(0, 120)));
  if (t.done?.document?.downloadUrl) {
    const docRes = await fetch(BASE + t.done.document.downloadUrl, { headers: { origin: BASE, cookie } });
    check("typed pass: the delivered document URL resolves (no 404)", docRes.status === 200,
      docRes.status + " for " + t.done.document.downloadUrl);
  } else {
    check("typed pass: the delivered document URL resolves (no 404)", false, "no document on the done event");
  }
}

try {
  await boot();
  await suite();
  await stop();
  console.log(failures === 0 ? "ok — " + passed + " checks" : failures + " FAILED (" + passed + " passed)");
  process.exit(failures === 0 ? 0 : 1);
} catch (err) {
  console.error("FAIL  " + (err && err.stack ? err.stack : err));
  await stop();
  process.exit(1);
}
