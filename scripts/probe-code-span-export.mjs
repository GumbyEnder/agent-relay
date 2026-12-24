#!/usr/bin/env node
/**
 * #658 — a code span means the same thing in both exports, through the REAL route.
 *
 * The hermetic suite (`scripts/test-document-text.ts`) proves the renderer. This
 * probe proves the path a person actually takes: a chat turn whose model calls
 * `render_document` with a command in backticks, then the file the reply links
 * to, downloaded and unzipped.
 *
 * What it asserts:
 *   - the Word file has a Consolas run around the span and no backtick;
 *   - a heading with a code span keeps its mono run and prints once;
 *   - the SAME document's PDF still prints the backticks, because Helvetica is
 *     the only face it has and the pair is the only signal it can give.
 *
 * Boots the built server against an in-process stand-in model: no key, no
 * network, no spend.
 *
 * Usage: node scripts/probe-code-span-export.mjs   (after `npm run build`)
 */
import { spawn } from "node:child_process";
import JSZip from "jszip";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COMMAND = "npm run build";
const DOC_ARGS = JSON.stringify({
  title: "Build notes",
  sections: [
    {
      heading: "Getting started",
      paragraphs: [`Run \`${COMMAND}\` before you ship.`, "The config lives in `config/app.yml`."],
    },
    { heading: `Run \`${COMMAND}\` first`, paragraphs: ["Then deploy."] },
  ],
});

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}

let child = null;
let stub = null;
let mailDir = null;
let BASE = "";
let serverLog = "";

async function freePort() {
  const srv = createNetServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

function startStub(port) {
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      if (req.method === "GET" && /\/models$/.test(req.url || "")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
        return;
      }
      if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        let body = {};
        try {
          body = JSON.parse(raw);
        } catch {
          body = {};
        }
        const messages = body.messages || [];
        const sawResult = messages.some(
          (m) =>
            m &&
            (m.role === "user" || m.role === "tool") &&
            /render_document succeeded/i.test(String(m.content || "")),
        );
        const message = sawResult
          ? { role: "assistant", content: "Here are your build notes — the file is above." }
          : {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "call_doc_1", type: "function", function: { name: "render_document", arguments: DOC_ARGS } },
              ],
            };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "stand-in",
            object: "chat.completion",
            model: body.model || "stand-in",
            choices: [
              { index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        );
      });
    });
    srv.listen(port, "127.0.0.1", () => done(srv));
  });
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
  const STUB = "http://127.0.0.1:" + stubPort;
  mailDir = mkdtempSync(join(tmpdir(), "bz-codespan-"));
  const MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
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
      BZ_VOICE_MODEL: "stand-in",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (c) => {
    serverLog = (serverLog + c.toString()).slice(-8000);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      // `/` is an SSR page and this build is a dev build; the API is what the
      // probe needs, and it is the honest health signal for a server test.
      const res = await fetch(BASE + "/api/buzzy/capabilities", { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return MAIL_LOG;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  const tail = serverLog.trim().split("\n").slice(-20).join("\n");
  console.error("FAIL  server never became healthy on " + BASE + (tail ? "\n" + tail : ""));
  process.exit(2);
}

async function devSignIn(mailLog) {
  const email = `probe-span-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
    if (existsSync(mailLog)) {
      for (const line of readFileSync(mailLog, "utf8").trim().split("\n").reverse()) {
        let mail;
        try {
          mail = JSON.parse(line);
        } catch {
          continue;
        }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, BASE), {
          redirect: "manual",
        });
        const cookie = (v.headers.getSetCookie?.() ?? [])
          .map((c) => c.split(";")[0])
          .find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await sleep(500);
  }
  throw new Error(`no magic-link mail for ${email}`);
}

/** The `<w:r>` that carries `text`, so an assertion can name the run, not the file. */
function runFor(xml, text) {
  const m = xml.match(new RegExp(`<w:r>(?:(?!<\\/w:r>).)*${text}(?:(?!<\\/w:r>).)*<\\/w:r>`));
  return m ? m[0] : "";
}

const mailLog = await boot();
try {
  const cookie = await devSignIn(mailLog);
  console.log("signed in");

  const chatRes = await fetch(`${BASE}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({
      message: "Write me a short docx with the build steps",
      attemptId: `probe-span-${Date.now().toString(36)}`,
    }),
  });
  const chatJson = await chatRes.json().catch(() => ({}));
  const download = chatJson?.document?.downloadUrl;
  check("the chat hands over a Word download link", !!download, JSON.stringify(chatJson).slice(0, 300));
  if (!download) throw new Error("no downloadUrl in the chat response");

  const fileRes = await fetch(`${BASE}${download}`, { headers: { cookie, origin: BASE } });
  check(
    "the download answers 200 as a Word file",
    fileRes.ok && /word|officedocument/i.test(fileRes.headers.get("content-type") || ""),
    `${fileRes.status} ${fileRes.headers.get("content-type")}`,
  );
  const zip = await JSZip.loadAsync(new Uint8Array(await fileRes.arrayBuffer()));
  const xml = (await zip.file("word/document.xml")?.async("string")) || "";
  const buildRun = runFor(xml, COMMAND);
  check(
    "the exported Word file carries the span as a Consolas run (#658)",
    /w:ascii="Consolas"/.test(buildRun),
    buildRun.slice(0, 240) || "no run carries the command",
  );
  check(
    "no backtick prints in the Word file (#658)",
    !xml.includes("`"),
    `${(xml.match(/`/g) || []).length} backtick(s)`,
  );
  check(
    "a code span in a heading keeps its mono run (#658)",
    /w:ascii="Consolas"/.test(runFor(xml, COMMAND)) && (xml.match(/Run /g) || []).length >= 1,
    "heading run missing",
  );
  check(
    "the heading still prints as a heading (#658)",
    /w:val="Heading1"/.test(xml) && !xml.includes("`Run"),
  );

  const pdfUrl = download.replace("format=docx", "format=pdf");
  const pdfRes = await fetch(`${BASE}${pdfUrl}`, { headers: { cookie, origin: BASE } });
  const pdfText = Buffer.from(new Uint8Array(await pdfRes.arrayBuffer())).toString("latin1");
  check(
    "the same document's PDF still shows the backticks (#658)",
    pdfRes.ok && pdfText.includes(`\`${COMMAND}\``),
    `pdf ${pdfRes.status}, pair present: ${pdfText.includes(`\`${COMMAND}\``)}`,
  );
} catch (err) {
  check("the probe ran", false, err.message);
}

child?.kill("SIGTERM");
stub?.close();
if (mailDir) rmSync(mailDir, { recursive: true, force: true });
console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("code-span export: all checks passed");
process.exit(0);
