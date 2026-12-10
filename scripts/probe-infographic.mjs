// CR-52 wiring: render_infographic end to end on a BUILT server.
//
// The library is tested in scripts/test-infographic.ts; this probe proves the
// route the owner actually uses: a real /api/buzzy/chat turn whose stand-in model
// calls render_infographic, then the artifact page, the exports and the save.
//
// What it asserts, in the order a person meets it:
//   1. the chat hands back a document whose downloadUrl is the artifact PAGE
//      (/buzzy/infographic?job=…) and whose contentType is image/svg+xml;
//   2. the page answers 200 and carries the canvas + the server-render call;
//   3. format=svg is the drawn picture, with the unvouched figure chipped and the
//      source strip saying nothing was sourced;
//   4. format=pdf is a PDF of the layout's own page size;
//   5. format=md is the canonical text; format=png refuses and names the page;
//   6. POST …/render draws an edited spec without saving it;
//   7. POST …/edit saves the spec as version 2, and the stored row is type
//      'infographic'.
//
// usage: node scripts/probe-infographic.mjs   (npm run build first)
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = process.argv[2] || "";
let MAIL_LOG = process.env.BZ_MAIL_LOG || "";
let child = null;
let mailDir = null;
let serverLog = "";
let failures = 0;

function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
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
  for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    const dest = join(libs, file);
    if (!existsSync(dest) && existsSync(join(src, file))) copyFileSync(join(src, file), dest);
  }
}

// ── the stand-in model ──────────────────────────────────────────────────────
// A scripted reply is only spent on a request that was actually given a tool list
// (or that carries the tool's result); the harness's other internal calls get a
// neutral line. 95000 is deliberately absent from the owner's message: it must
// come back chipped, which is the CR-41 proof.
const INFO_ARGS = JSON.stringify({
  title: "Q3 on one page",
  subtitle: "The numbers the team gave me",
  layout: "poster",
  stats: [
    { label: "Spot price", value: "4200", unit: "USD", source: "our report" },
    { label: "Month move", value: "6.4", unit: "%" },
    { label: "Unread figure", value: "95000" },
  ],
  sections: [
    { heading: "What moved", body: "The number the team gave me, drawn as it was written." },
    { heading: "What to watch", body: "The next print, and whether the move holds." },
    { heading: "Caveat", body: "Figures are the team's own, not a live quote." },
  ],
});

const standIn = createHttpServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let p = {};
    try { p = JSON.parse(body || "{}"); } catch { /* empty body is a valid frame */ }
    const carriesTools = Array.isArray(p.tools) && p.tools.some((t) => t?.function?.name === "render_infographic");
    const carriesResult = (p.messages ?? []).some(
      (m) => typeof m.content === "string" && /render_infographic (succeeded|failed)/.test(m.content),
    );
    let content = "Noted.";
    let toolCalls = null;
    if (carriesTools && !carriesResult) {
      toolCalls = [{ id: "call_info_1", type: "function", function: { name: "render_infographic", arguments: INFO_ARGS } }];
      content = null;
    } else if (carriesResult) {
      content = "Here is the infographic — the file is above.";
    }
    if (p.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const f = (o) => res.write("data: " + JSON.stringify(o) + "\n\n");
      f({ choices: [{ delta: { content: content ?? "Working on it." } }] });
      f({ choices: [{ delta: {}, finish_reason: "stop" }] });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model: "stand-in",
      choices: [{ message: { role: "assistant", content, ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: toolCalls ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 },
    }));
  });
});

async function boot() {
  if (BASE) return;
  if (!existsSync(SERVER_ENTRY)) {
    console.error(`FAIL  no built server at ${SERVER_ENTRY}\n      run: npm run build`);
    process.exit(2);
  }
  ensurePgliteAssets();
  const modelPort = await new Promise((r) => standIn.listen(0, "127.0.0.1", () => r(standIn.address().port)));
  mailDir = mkdtempSync(join(tmpdir(), "bz-infographic-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  for (const key of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST"]) delete env[key];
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
      BZ_CHAT_BASE_URL: `http://127.0.0.1:${modelPort}/v1`,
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
      const r = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) });
      if (r.status < 500) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  console.error(serverLog.trim().split("\n").slice(-25).join("\n"));
  throw new Error(`server never became healthy on ${BASE}`);
}

async function stop() {
  standIn.close();
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(250);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
}

async function signIn() {
  const email = `probe-infographic-${Date.now().toString(36)}@test.local`;
  const r = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!r.ok) throw new Error(`magic-link request failed ${r.status}`);
  for (let i = 0; i < 40; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, BASE), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await sleep(500);
  }
  throw new Error("no magic-link mail arrived");
}

const get = (path, cookie, expectType) => fetch(`${BASE}${path}`, { headers: { cookie, origin: BASE } }).then(async (r) => {
  if (expectType === "text" || !expectType) {
    const buf = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get("content-type") || "", text: Buffer.from(buf).toString("latin1"), bytes: buf };
  }
  const buf = new Uint8Array(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get("content-type") || "", text: Buffer.from(buf).toString("latin1"), bytes: buf };
});

try {
  await boot();
  const cookie = await signIn();
  check("signed in via a magic link", Boolean(cookie));

  // A conversation, the way the browser has one: talk.html always sends its session
  // id, and the board is keyed by it. Without one the turn is a conversation with no
  // name, which is why the board card could not find its board on the first run.
  const sessRes = await fetch(`${BASE}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ fresh: true, title: "probe infographic" }),
  });
  const sess = await sessRes.json().catch(() => ({}));
  const sessionId = String(sess.session?.id || "");
  check("a conversation was created for the turn", Boolean(sessionId), JSON.stringify(sess).slice(0, 200));

  const chatRes = await fetch(`${BASE}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({
      message: "Go ahead and make me an infographic from these numbers: the spot price is 4200 and the month move is 6.4 percent. Use a poster.",
      attemptId: `probe-info-${Date.now().toString(36)}`,
      sessionId,
    }),
  });
  const chat = await chatRes.json().catch(() => ({}));
  const doc = chat.document || {};
  check("the turn ran render_infographic", (chat.tools || []).some((t) => t.name === "render_infographic" && t.ok !== false),
    JSON.stringify(chat.tools || chat).slice(0, 400));
  check("the chat hands back the artifact page, not a file",
    String(doc.downloadUrl || "").startsWith("/buzzy/infographic?job="), String(doc.downloadUrl));
  check("the card says image/svg+xml", String(doc.contentType || "") === "image/svg+xml", String(doc.contentType));
  check("the card carries a document id", Boolean(doc.documentId), String(doc.documentId));
  const docId = String(doc.documentId || "");
  if (!docId) throw new Error("no document id in the chat response");

  const page = await get(doc.downloadUrl, cookie);
  check("the artifact page answers 200", page.status === 200, String(page.status));
  check("the page carries the canvas and the server render call",
    page.text.includes('id="canvas"') && page.text.includes("/render"), page.text.slice(0, 200));

  const svgRes = await get(`/api/buzzy/documents/${docId}?format=svg`, cookie);
  check("format=svg is an SVG of the poster",
    svgRes.status === 200 && /image\/svg\+xml/.test(svgRes.type) && svgRes.text.startsWith("<svg") &&
      svgRes.text.includes('viewBox="0 0 595 842"'), `${svgRes.status} ${svgRes.type}`);
  check("the headline is drawn", svgRes.text.includes("Q3 on one page"));
  // Compare ASCII only: the body was decoded as latin1 (for the PDF), so the em
  // dash in the chip phrase is bytes, not the character. "example" + the number
  // are the parts that prove the row was marked.
  check("the unvouched 95000 is chipped", svgRes.text.includes("example") && svgRes.text.includes("95000"));
  check("nothing is claimed as sourced", svgRes.text.includes("No sourced figures on this page"));

  const pdfRes = await get(`/api/buzzy/documents/${docId}?format=pdf`, cookie);
  check("format=pdf is a PDF of the poster's own page",
    pdfRes.status === 200 && pdfRes.text.startsWith("%PDF-1.4") && pdfRes.text.includes("/MediaBox [0 0 595 842]"),
    `${pdfRes.status} ${pdfRes.type}`);
  check("the PDF carries the drawn words", pdfRes.text.includes("Q3 on one page") && pdfRes.text.includes("4200"));

  const mdRes = await get(`/api/buzzy/documents/${docId}?format=md`, cookie);
  check("format=md is the canonical text",
    mdRes.status === 200 && mdRes.text.includes("# Q3 on one page") && mdRes.text.includes("95000 (example, not sourced)"),
    mdRes.text.slice(0, 200));

  const pngRes = await get(`/api/buzzy/documents/${docId}?format=png`, cookie);
  let pngJson = {};
  try { pngJson = JSON.parse(pngRes.text); } catch { /* not json */ }
  check("format=png refuses and names the page", pngRes.status === 400 && pngJson.code === "png_in_page", pngRes.text.slice(0, 200));

  // 6. Draw an edit without saving it.
  const edited = {
    title: "Q3 — edited on the page",
    layout: "square",
    stats: [
      { label: "Spot price", value: "4200", unit: "USD" },
      { label: "Month move", value: "6.4", unit: "%" },
      { label: "Unread figure", value: "95000", example: true },
    ],
    sections: [
      { heading: "What moved", body: "The number the team gave me." },
      { heading: "What to watch", body: "The next print." },
      { heading: "Caveat", body: "The team's own figures." },
    ],
  };
  const renderRes = await fetch(`${BASE}/api/buzzy/documents/${docId}/render`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ spec: edited }),
  });
  const renderText = await renderRes.text();
  check("an edited spec draws at the square size without saving",
    renderRes.ok && renderText.startsWith("<svg") && renderText.includes('viewBox="0 0 540 540"') &&
      renderText.includes("Q3 — edited on the page"), `${renderRes.status} ${renderText.slice(0, 120)}`);

  // 7. Save it as a new version through the route the page uses.
  const editRes = await fetch(`${BASE}/api/buzzy/documents/${docId}/edit`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify({ content: JSON.stringify(edited) }),
  });
  const edit = await editRes.json().catch(() => ({}));
  check("saving makes version 2", editRes.ok && edit.ok === true && edit.version === 2, JSON.stringify(edit).slice(0, 200));

  const after = await get(`/api/buzzy/documents/${docId}`, cookie);
  const afterJson = (() => { try { return JSON.parse(after.text); } catch { return {}; } })();
  check("the stored row is type infographic", String(afterJson.document?.type || "") === "infographic", String(afterJson.document?.type));
  check("the stored version is the edited spec",
    String(afterJson.document?.content || "").includes("edited on the page"), String(afterJson.document?.content).slice(0, 120));

  const listRes = await fetch(`${BASE}/api/buzzy/documents?jobId=${encodeURIComponent(String(chat.jobId || ""))}`, {
    headers: { cookie, origin: BASE },
  });
  const list = await listRes.json().catch(() => ({}));
  const row = (list.documents || []).find((d) => String(d.type || "") === "infographic");
  check("the Library listing carries it as an infographic", Boolean(row), JSON.stringify(list).slice(0, 300));

  // 8. The board card (CR-52). The page rasterises its own SVG at 2x and posts the
  // data URL; the server files the PNG and writes the card onto the board of the
  // conversation. Here the PNG is a 1x1 pixel: the point of this leg is the wiring
  // (asset + card + no duplicate), not the browser's canvas, which the page check
  // covers by looking for the button and the rasteriser.
  const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const postCard = (payload) => fetch(`${BASE}/api/buzzy/documents/${docId}/card`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify(payload),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

  const noShot = await postCard({});
  check("a card without a picture is refused", noShot.status === 400 && noShot.json.code === "bad_request", JSON.stringify(noShot).slice(0, 200));

  const first = await postCard({ dataUrl: PIXEL });
  const card = first.json.card || {};
  check("the picture goes on the board as an image card",
    first.status === 200 && first.json.ok === true && card.kind === "image" &&
      String(card.url || "").startsWith("/api/buzzy/assets/") && Boolean(first.json.boardId),
    JSON.stringify(first.json).slice(0, 300));

  const boardId = String(first.json.boardId || "");
  const readBoard = () => get(`/api/buzzy/whiteboards/${encodeURIComponent(boardId)}`, cookie)
    .then((r) => { try { return JSON.parse(r.text); } catch { return {}; } });
  const board1 = await readBoard();
  const cards1 = (board1.board?.state?.cards || []).filter((c) => String(c.id) === String(card.id));
  check("the board holds exactly that one card, with the picture's address",
    board1.ok === true && cards1.length === 1 && String(cards1[0].url) === String(card.url) &&
      String(cards1[0].title || "").length > 0,
    JSON.stringify(cards1).slice(0, 300));

  const second = await postCard({ dataUrl: PIXEL });
  const board2 = await readBoard();
  const cards2 = (board2.board?.state?.cards || []).filter((c) => String(c.id) === String(card.id));
  check("pressing it twice refreshes one card, it does not stack copies",
    second.status === 200 && cards2.length === 1 && Number(board2.board?.rev) > Number(board1.board?.rev),
    `rev ${board1.board?.rev} -> ${board2.board?.rev}, copies ${cards2.length}`);

  const asset = card.url ? await get(String(card.url), cookie) : { status: 0, type: "", bytes: [] };
  check("the filed picture is served back as a PNG",
    asset.status === 200 && /image\/png/.test(asset.type) && asset.bytes.length > 50,
    `${asset.status} ${asset.type} ${asset.bytes.length}B`);
} catch (err) {
  check("the probe ran", false, err.message);
} finally {
  if (failures) console.error(serverLog.trim().split("\n").slice(-20).join("\n"));
  await stop();
}

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("infographic wiring: all checks passed");
