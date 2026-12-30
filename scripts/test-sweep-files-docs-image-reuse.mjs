#!/usr/bin/env node
// BZ006: reusing content-addressed image bytes must keep the original project.
// Owns an isolated built server, dev auth and a loopback image-provider stand-in.
// Automatically included by scripts/run-sweep-tests.mjs after npm run build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PNG } from "pngjs";

const ROOT = resolve(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "bz006-"));
let child;
let serverLog = "";
let provider;
let failures = 0;
process.on("exit", () => { if (child && child.exitCode === null) child.kill("SIGKILL"); });
const check = (name, value, detail = "") => {
  console.log(`${value ? "PASS" : "FAIL"} ${name}${!value && detail ? `: ${detail}` : ""}`);
  if (!value) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function listen(server) {
  // Other night-shift workers own the usual application/debug ports.
  for (;;) {
    const port = 40000 + Math.floor(Math.random() * 20000);
    try {
      await new Promise((res, rej) => {
        server.once("error", rej);
        server.listen(port, "127.0.0.1", res);
      });
      server.removeAllListeners("error");
      return port;
    } catch (e) { if (e.code !== "EADDRINUSE") throw e; }
  }
}
function picture(red, green) {
  const png = new PNG({ width: 96, height: 64 });
  for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) {
    const i = (y * 96 + x) * 4;
    png.data.set([x < 48 ? red : 240, green, y < 32 ? 90 : 210, 255], i);
  }
  return PNG.sync.write(png);
}
const original = picture(30, 160);
const output = picture(200, 70);
let providerImage = output;
const dataUrl = (bytes) => `data:image/png;base64,${bytes.toString("base64")}`;
const requests = [];

try {
  provider = createServer(async (req, res) => {
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "local-stand-in", context_length: 32000 }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(request);
    const infographic = request.messages?.some((m) => m.role === "user" && typeof m.content === "string" && /\binfographic\b/i.test(m.content)) &&
      request.tools?.some((t) => t.function?.name === "render_infographic") &&
      !request.messages?.some((m) => typeof m.content === "string" && /render_infographic (succeeded|failed)/.test(m.content));
    const content = "The test picture is saved.";
    if (request.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    const tool_calls = infographic ? [{ id: "call_bz006_infographic", type: "function", function: {
      name: "render_infographic", arguments: JSON.stringify({
        title: "Image reuse test", layout: "poster",
        stats: [{ label: "First", value: "1" }, { label: "Second", value: "2" }, { label: "Third", value: "3" }],
        sections: [{ heading: "One", body: "First test section." }, { heading: "Two", body: "Second test section." }, { heading: "Three", body: "Third test section." }],
      }),
    } }] : undefined;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: "local-stand-in", choices: [{ message: { role: "assistant", content: infographic ? null : content, tool_calls,
      images: [{ image_url: { url: dataUrl(providerImage) } }],
    }, finish_reason: infographic ? "tool_calls" : "stop" }] }));
  });
  const providerPort = await listen(provider);
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise((r) => reservation.close(r));
  const base = `http://127.0.0.1:${port}`;
  // Whitelist: never inherit a real database, mail service or provider credential.
  const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "SYSTEMROOT"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  Object.assign(env, {
    NODE_ENV: "production", PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1", NITRO_HOST: "127.0.0.1",
    BETTER_AUTH_URL: base, BETTER_AUTH_TRUSTED_ORIGINS: base, BETTER_AUTH_SECRET: "bz006-isolated-test-secret-32-characters",
    BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_DEFAULT_PLAN: "pro", AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: scratch,
    BZ_CHAT_BASE_URL: `http://127.0.0.1:${providerPort}/v1`, BZ_CHAT_KEY: "local-test", BZ_IMAGE_MODEL: "local-image-stand-in",
    BZ_CHAT_MODEL: "local-stand-in", BZ_EXTRACT_MODEL: "local-stand-in",
  });
  child = spawn(process.execPath, [join(ROOT, ".output/server/index.mjs")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  writeFileSync(join(scratch, "server.json"), JSON.stringify({ pid: child.pid, base, providerPort }));
  console.log(`Started isolated BeeZilla server at ${base} (pid ${child.pid}); local provider port ${providerPort}`);
  child.stdout.on("data", (v) => { serverLog += v; });
  child.stderr.on("data", (v) => { serverLog += v; });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(base, { signal: AbortSignal.timeout(1000) })).status < 500) { ready = true; break; } } catch { /* starting */ }
    await sleep(250);
  }
  assert.ok(ready, "isolated built server started");
  async function signIn(email) {
    const sent = await fetch(`${base}/api/auth/sign-in/magic-link`, {
      method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, callbackURL: "/" }), signal: AbortSignal.timeout(45000),
    });
    assert.ok(sent.ok, `local dev sign-in: ${sent.status}`);
    let url;
    for (let i = 0; i < 60 && !url; i++) {
      try { url = readFileSync(join(scratch, "outbound-mail.jsonl"), "utf8").trim().split("\n").map((v) => JSON.parse(v)).reverse().find((m) => m.to === email)?.actionUrl; } catch { /* pending */ }
      if (!url) await sleep(100);
    }
    assert.ok(url, "local dev inbox link exists");
    const verified = await fetch(url, { redirect: "manual" });
    const cookie = verified.headers.getSetCookie().map((v) => v.split(";")[0]).join("; ");
    assert.match(cookie, /session_token=/);
    return cookie;
  }
  const cookie = await signIn("bz006-owner@example.test");
  const other = await signIn("bz006-other@example.test");
  async function api(path, body, auth = cookie) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET", headers: { cookie: auth, origin: base, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(45000),
    });
    return { status: response.status, data: await response.json() };
  }
  for (const [id, title] of [["job_bz006_original", "Original project"], ["job_bz006_reuse", "Reused image project"], ["job_bz006_reference", "Reference image project"]]) {
    assert.equal((await api("/api/buzzy/jobs", { id, title, status: "In progress", data: {} })).status, 200);
  }
  const file = (jobId, name = "shared-picture.png", auth = cookie) => api("/api/buzzy/art", { action: "file", jobId, name, dataUrl: dataUrl(original) }, auth);
  const first = await file("job_bz006_original");
  assert.equal(first.status, 200);
  const id = first.data.image.id;
  console.log(`Original asset: ${id}`);

  const rendered = await api("/api/buzzy/art", { action: "render", jobId: "job_bz006_reference", prompt: "Use the original picture as a reference", refs: [dataUrl(original)] });
  assert.equal(rendered.status, 200, JSON.stringify(rendered.data));
  check("reference reuse actually reached the local image provider", requests.some((r) => r.messages?.[0]?.content?.some?.((p) => p.image_url?.url === dataUrl(original))));
  const afterReference = await api("/api/buzzy/projects/job_bz006_original");
  check("reference reuse keeps the original project's deliverable", afterReference.data.deliverables.some((a) => String(a.id) === String(id)));
  const reference = await api("/api/buzzy/projects/job_bz006_reference");
  check("the second project records the image as a source", reference.data.sources.some((s) => s.kind === "reference" && s.url === `/api/buzzy/assets/${id}`));
  check("the reference is not counted as a generated deliverable", !reference.data.deliverables.some((a) => String(a.id) === String(id)));
  const referenceSketch = await api("/api/buzzy/art?job=job_bz006_reference");
  check("Sketch can still list the reused reference", referenceSketch.data.images.some((a) => String(a.id) === String(id)));

  const reused = await file("job_bz006_reuse");
  assert.equal(reused.status, 200);
  check("reuse keeps one content-addressed image", String(reused.data.image.id) === String(id));
  assert.equal((await file("job_bz006_reuse")).status, 200);
  for (const job of ["job_bz006_original", "job_bz006_reuse"]) {
    const project = await api(`/api/buzzy/projects/${job}`);
    check(`${job}: exactly one deliverable survives repeated reuse`, project.data.deliverables.filter((a) => String(a.id) === String(id)).length === 1);
    const sketch = await api(`/api/buzzy/art?job=${job}`);
    check(`${job}: Sketch still lists the picture`, sketch.data.images.some((a) => String(a.id) === String(id)));
  }
  const assets = await api("/api/buzzy/assets");
  check("Library keeps the image's original project association", assets.data.items.find((a) => String(a.id) === String(id))?.job_id === "job_bz006_original");
  const edited = await api("/api/buzzy/art", { action: "edit", jobId: "job_bz006_reuse", imageId: Number(id), mask: dataUrl(original), instruction: "Change the selected area" });
  check("a reused picture can still be edited in its second project", edited.status === 200);
  const outputProject = await api("/api/buzzy/projects/job_bz006_reference");
  check("deduplicated edit output also stays in its original project", outputProject.data.deliverables.some((a) => String(a.id) === String(rendered.data.image.id)));
  check("another account cannot read the original project", (await api("/api/buzzy/projects/job_bz006_original", null, other)).status === 404);
  check("another account cannot read the reused project's Sketch", (await api("/api/buzzy/art?job=job_bz006_reuse", null, other)).status === 404);
  const blob = await fetch(`${base}/api/buzzy/assets/${id}`, { headers: { cookie } });
  check("the original picture bytes stay unchanged", original.equals(Buffer.from(await blob.arrayBuffer())));
  const foreignBlob = await fetch(`${base}/api/buzzy/assets/${id}`, { headers: { cookie: other } });
  check("another account cannot download the reused asset", foreignBlob.status === 404);
  assert.equal((await api("/api/buzzy/jobs", {
    id: "job_bz006_foreign_links", title: "Foreign links", data: { image: { url: `/api/buzzy/assets/${id}` }, artifacts: [{ id }], sources: [{ kind: "reference", url: `/api/buzzy/assets/${id}` }] },
  }, other)).status, 200);
  check("a forged project link cannot expose another account's image", (await api("/api/buzzy/projects/job_bz006_foreign_links", null, other)).data.deliverables.length === 0);
  check("a forged Sketch link cannot expose another account's image", (await api("/api/buzzy/art?job=job_bz006_foreign_links", null, other)).data.images.length === 0);

  // The same deduplication happens when Talk makes an image. The output bytes
  // deliberately match the earlier Sketch output, so its original job must stay.
  for (const title of ["First image chat", "Second image chat"]) {
    const jobId = `job_bz006_${title.startsWith("First") ? "chat_first" : "chat_second"}`;
    assert.equal((await api("/api/buzzy/jobs", { id: jobId, title, data: {} })).status, 200);
    const session = (await api("/api/buzzy/sessions", { fresh: true, title, jobId })).data.session;
    const chat = await api("/api/buzzy/chat", {
      jobId, sessionId: session.id, message: "Go ahead and draw me a picture of a garden", execute: true, choice: "go", attemptId: `bz006-${session.id}`,
    });
    assert.equal(chat.status, 200, JSON.stringify(chat.data));
    assert.equal(chat.data.image?.url, `/api/buzzy/assets/${rendered.data.image.id}`, JSON.stringify(chat.data));
    const project = await api(`/api/buzzy/projects/${chat.data.jobId}`);
    check(`${title}: the reused image is still a project deliverable`, project.data.deliverables.some((a) => String(a.id) === String(rendered.data.image.id)), JSON.stringify(project.data));
    if (title.startsWith("First")) {
      providerImage = picture(80, 220);
      const followup = await api("/api/buzzy/chat", {
        jobId, sessionId: session.id, message: "Draw me another picture of a garden", execute: true, choice: "go", attemptId: `bz006-next-${session.id}`,
      });
      assert.equal(followup.status, 200);
      assert.ok(followup.data.image?.url && followup.data.image.url !== chat.data.image.url);
      const later = await api(`/api/buzzy/projects/${jobId}`);
      check("a later Talk image keeps the earlier reused image on the project", later.data.deliverables.some((a) => String(a.id) === String(rendered.data.image.id)));
      check("the later Talk image is also filed on that project", later.data.deliverables.some((a) => a.url === followup.data.image.url));
      providerImage = output;
    }
  }
  check("Talk reuse keeps the Sketch output's original Library project", (await api("/api/buzzy/assets")).data.items.find((a) => String(a.id) === String(rendered.data.image.id))?.job_id === "job_bz006_reference");

  // Filing an infographic card is another storeImage caller. Reuse the same
  // original PNG, then press again to verify the new project's link is idempotent.
  const infographicSession = (await api("/api/buzzy/sessions", { fresh: true, title: "Infographic image reuse" })).data.session;
  const infographic = await api("/api/buzzy/chat", {
    sessionId: infographicSession.id, message: "Go ahead and make me an infographic: first is 1, second is 2 and third is 3. Use a poster.",
    execute: true, choice: "go", attemptId: `bz006-${infographicSession.id}`,
  });
  assert.equal(infographic.status, 200, JSON.stringify(infographic.data));
  const docId = infographic.data.document?.documentId;
  assert.ok(docId, JSON.stringify(infographic.data));
  for (let i = 0; i < 2; i++) assert.equal((await api(`/api/buzzy/documents/${docId}/card`, { dataUrl: dataUrl(original) })).status, 200);
  const infographicProject = await api(`/api/buzzy/projects/${infographic.data.jobId}`);
  check("the infographic's reused PNG is discoverable exactly once", infographicProject.data.deliverables.filter((a) => String(a.id) === String(id)).length === 1);
  check("infographic reuse keeps the image on the original project", (await api("/api/buzzy/projects/job_bz006_original")).data.deliverables.some((a) => String(a.id) === String(id)));

  if (process.env.BZ006_EVIDENCE && !failures) {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true, args: ["--mute-audio"], ...(process.env.BZ006_BROWSER ? { executablePath: process.env.BZ006_BROWSER } : {}) });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await context.route("**/*", (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await context.addCookies(cookie.split("; ").map((v) => ({ name: v.slice(0, v.indexOf("=")), value: v.slice(v.indexOf("=") + 1), domain: "127.0.0.1", path: "/" })));
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      const { arguments: args } = await cdp.send("Browser.getBrowserCommandLine");
      assert.ok(args.includes("--mute-audio"), "isolated headless browser mute verified before navigation");
      for (const job of ["job_bz006_original", "job_bz006_reuse"]) {
        await page.goto(`${base}/buzzy/project?job=${job}`);
        const download = page.locator(`#deliverables a[href="/api/buzzy/assets/${id}"]`);
        await download.waitFor({ state: "visible" });
        assert.equal(await download.count(), 1, "one image download is visible in the project");
        const downloaded = await context.request.get(`${base}/api/buzzy/assets/${id}`);
        assert.ok(original.equals(await downloaded.body()), "visible project download returns the original image");
        await page.screenshot({ path: join(process.env.BZ006_EVIDENCE, `${job}.png`), fullPage: true });
      }
      console.log("PASS original and reused project downloads verified in isolated muted headless browser; screenshots saved");
    } finally { await browser.close(); }
  }
  assert.equal(failures, 0, `${failures} image reuse regression checks failed`);
} finally {
  if (child && child.exitCode === null) {
    const stopped = once(child, "exit");
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 5000);
    await stopped;
    clearTimeout(kill);
    console.log("Stopped isolated BeeZilla server");
  }
  if (provider?.listening) {
    await new Promise((r) => provider.close(r));
    console.log("Stopped local image-provider stand-in");
  }
  if (process.env.BZ006_EVIDENCE) writeFileSync(join(process.env.BZ006_EVIDENCE, "app.log"), serverLog.replace(/([?&]token=)[^&\s]+/g, "$1[redacted]"));
  rmSync(scratch, { recursive: true, force: true });
}
