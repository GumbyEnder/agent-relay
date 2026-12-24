// npx tsx scripts/test-sweep-lockdown-every-door.ts
// Every way out of BeeZilla, and what Lockdown does to each.
//
// 1. A table of all the places in BeeZilla's server that can reach another machine. The list is made
//    by reading the source, so a new outside call that is not in the table fails here: whoever adds
//    one has to say what Lockdown does to it. The same goes for a new package.
// 2. Every BeeZilla route, found in the source too, is called with every method and every action as
//    somebody who is not in Lockdown and as somebody who is. The first shows that the calls really do
//    reach out; the second may reach the one AI that answers, and nothing else.
// 3. The asks that make something (music, pictures, 3D, video, a web lookup…) in a conversation, and
//    Lockdown switched on while such a turn is under way.
// 4. What BeeZilla does by herself, and what reaches other people without leaving the server: the Hive,
//    its counter, the web search for a need, the store's listings and what a Generous person gives.
// The database is real, every outside address is a stand-in, and the names of hosts are not looked up.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { H3 } from "h3";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 30).join("\n       ")}`); }
};

// ── 1. The table ────────────────────────────────────────────────────────────────────────────────
type Lockdown =
  | "refused"        // nothing is sent; the caller is told Lockdown is on
  | "the one AI"     // the AI that answers this person, and no other
  | "the same for everyone" // a fixed public address; nothing about the person or their work is in it
  | "only a job's number"   // asks after something started before Lockdown; no words, no files
  | "only taking down" // nothing new goes there; what is up from before comes down, once
  | "down only"      // the app's link to the website: work comes down, none goes up
  | "their own ask"  // the person presses it, and it takes something away outside
  | "not theirs";    // does not carry a BeeZilla person's work
/** "file › function": how many outside calls it holds, where they go, what Lockdown does. */
const DOORS: Record<string, [calls: number, goes: string, lockdown: Lockdown]> = {
  // The AI that answers
  "buzzy/llm.ts › streamAttempt": [1, "the chat model", "the one AI"],
  "buzzy/llm.ts › postCompletionJson": [1, "the chat model", "the one AI"],
  "buzzy/voice.ts › voiceCompletionOnce": [1, "the speech model that reads aloud", "the one AI"],
  "buzzy/asr.ts › transcribeAudio": [1, "the speech model that writes down", "the one AI"],
  "buzzy/pricing.ts › load": [1, "the price list of the chat provider", "the same for everyone"],
  "buzzy/userKeys.ts › resolvesPublic": [1, "the name of the AI address the person typed", "the one AI"],
  // Pictures, video, 3D, music
  "buzzy/art.ts › ask": [1, "the picture maker", "refused"],
  "buzzy/art.ts › fetchImageUrl": [1, "the picture maker's link to a finished picture", "refused"],
  "buzzy/vision.ts › lookOnce": [1, "the model that looks at pictures", "refused"],
  "buzzy/animateTurn.ts › modelPlanner": [1, "the model that plans a movement", "refused"],
  "buzzy/video.ts › startKitJob": [1, "the video service", "refused"],
  "buzzy/video.ts › readVideoJob": [1, "the video service", "only a job's number"],
  "buzzy/video.ts › fetchVideoFile": [1, "the video service", "only a job's number"],
  "buzzy/clip.ts › clipCaps": [1, "the video maker's list of lengths", "the same for everyone"],
  "buzzy/clip.ts › startClip": [1, "the video maker", "refused"],
  "buzzy/clip.ts › readClip": [1, "the video maker", "only a job's number"],
  "buzzy/clip.ts › fetchClip": [1, "the video maker", "only a job's number"],
  "buzzy/models3d.ts › fetchImpl": [1, "the 3D maker", "refused"],
  "buzzy/models3d.ts › __setMeshyFetchForTests": [1, "the 3D maker, in tests", "refused"],
  "buzzy/music.ts › generateMusic": [2, "the music maker, or BeeZilla's own music gateway", "refused"],
  // Mail: a document somebody approved for sending (mailGate.ts asks before either way out)
  "buzzy/mailSender.ts › sendViaResend": [1, "the mail provider", "refused"],
  "buzzy/mailSender.ts › sendViaSmtp": [1, "the mail server", "refused"],
  // The web
  "buzzy/search.ts › webSearch": [1, "web search", "refused"],
  "buzzy/website.ts › (file)": [1, "remembers the platform's fetch; sends nothing", "refused"],
  "buzzy/website.ts › guardedPublicFetch": [4, "any website", "refused"],
  "buzzy/website.ts › hostBlocked": [1, "the name of a website", "refused"],
  "buzzy/website.ts › resolvePublicAddress": [1, "the name of a website", "refused"],
  "buzzy/videoBookJob.ts › fetchSourceText": [1, "public books and encyclopedias, for a video book", "refused"],
  "buzzy/boardPicture.ts › fetchBoardPicture": [1, "a picture link dropped on the board", "refused"],
  "buzzy/apiNode.ts › (file)": [1, "the name of an address on an API card", "refused"],
  "buzzy/apiNode.ts › once": [2, "the address on an API card", "refused"],
  // BeeZilla's browser
  "buzzy/browser.ts › hb": [1, "the page reader", "refused"],
  "buzzy/remoteBrowser.ts › findProfile": [1, "the browser service", "refused"],
  "buzzy/remoteBrowser.ts › hyperbrowserProfile": [1, "the browser service", "refused"],
  "buzzy/remoteBrowser.ts › forgetSignIns": [1, "the browser service: forget this person", "their own ask"],
  "buzzy/remoteBrowser.ts › openHyperbrowser": [5, "the browser service", "refused"],
  "buzzy/remoteBrowser.ts › openCdpBrowser": [1, "the browser service", "refused"],
  "buzzy/remoteBrowser.ts › checkWhere": [1, "where the browser's own address is", "refused"],
  "buzzy/remoteBrowser.ts › (file)": [1, "the name of a website the browser opens", "refused"],
  "buzzy/cdp.ts › connect": [2, "the browser service", "refused"],
  // This computer and the cloud: down is allowed, up is not (test-sweep-lockdown-push.ts)
  "buzzy/cloudSyncLocal.ts › call": [1, "the person's own BeeZilla account on the website", "down only"],
  // The Hive, from a person's own computer: on the website it is a function call and not a door. What
  // BeeZilla looks up on the web for a need goes through "The web" above. 4. shows all of it.
  "hive/client.ts › doorTo": [1, "the Hive on the website", "only taking down"],
  "buzzy/hiveSide.ts › counterAt": [1, "the Hive's counter on the website", "only taking down"],
  // The app
  "buzzy/chat.nitro.ts › readDesktopRelease": [1, "which version of the app is newest", "the same for everyone"],
  "buzzy/linux-release.ts › createLinuxReleaseReader": [1, "which version of the app is newest", "the same for everyone"],
  "buzzy/localFolder.ts › reveal": [1, "opens a folder on this computer; no network", "not theirs"],
  // What the app may spend on the website's keys
  "inference-gateway.nitro.ts › (file)": [2, "the chat model; the music maker", "the one AI"],
  "search-gateway.nitro.ts › (file)": [1, "web search", "refused"],
  // Dev Boards: agents' tickets and sign-in letters, not a BeeZilla person's work
  "reply-webhook.ts › dispatchReplyWebhook": [1, "the address an agent gave for its own ticket", "not theirs"],
  "mailer.ts › getSmtp": [2, "sign-in letters", "not theirs"],
  "mailer.ts › sendViaResend": [1, "sign-in letters", "not theirs"],
};
/** Packages BeeZilla's server loads. A new one may talk to the network by itself: look, then add it. */
const PACKAGES = ["@electric-sql/pglite", "@tanstack/react-start/server", "archiver", "better-auth", "clsx", "docx", "exceljs",
  "gifenc", "h3", "jpeg-js", "jszip", "kysely", "nodemailer", "pg", "pngjs", "pptxgenjs", "tailwind-merge", "zod"];

/** The files BeeZilla's routes load, from its handlers down, and every outside call in them. */
function readDoors(edit: (file: string, text: string) => string = (_f, t) => t) {
  const file = (p: string) => [p, p + ".ts", p + ".tsx", join(p, "index.ts")].find((f) => existsSync(f) && statSync(f).isFile());
  const queue = readdirSync(join(ROOT, "src/lib/buzzy")).filter((f) => f.endsWith(".nitro.ts")).map((f) => join(ROOT, "src/lib/buzzy", f));
  // Not behind a BeeZilla route: what she does by herself, and the Hive's own front door.
  queue.push(join(ROOT, "src/lib/buzzy/advocate.plugin.ts"), join(ROOT, "src/lib/hive/hive.nitro.ts"));
  for (const g of ["inference", "music", "search"]) queue.push(join(ROOT, `src/lib/${g}-gateway.nitro.ts`));
  const NET = /^(?:node:)?(?:http|https|http2|net|tls|dgram|dns|dns\/promises|child_process|undici|nodemailer|ws)$/;
  const GLOBALS = new Set(["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]);
  const seen = new Set<string>(), doors = new Map<string, number>(), packages = new Set<string>();
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const source = ts.createSourceFile(f, edit(f, readFileSync(f, "utf8")), ts.ScriptTarget.Latest, true);
    const names = new Set<string>();
    const inside = (n: ts.Node): string => {
      for (let p: ts.Node | undefined = n; p; p = p.parent) {
        if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText();
        if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent)) return p.parent.name.getText();
      }
      return "(file)";
    };
    const door = (n: ts.Node) => {
      const key = `${relative(join(ROOT, "src/lib"), f).replace(/\\/g, "/")} › ${inside(n)}`;
      doors.set(key, (doors.get(key) ?? 0) + 1);
    };
    const visit = (n: ts.Node): void => {
      const from = (ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly) || (ts.isExportDeclaration(n) && !n.isTypeOnly) ? n.moduleSpecifier
        : ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword ? n.arguments[0] : undefined;
      if (from && ts.isStringLiteralLike(from)) {
        const spec = from.text;
        const target = spec.startsWith("@/") ? file(join(ROOT, "src", spec.slice(2))) : spec.startsWith(".") ? file(resolve(dirname(f), spec.split("?")[0]!)) : undefined;
        if (target && /\.tsx?$/.test(target)) queue.push(target);
        if (!/^[.@]\/|^\.\.?\/|^node:/.test(spec) && !NET.test(spec)) packages.add(spec.startsWith("@") ? spec : spec.split("/")[0]!);
        if (NET.test(spec)) {
          if (spec === "nodemailer") packages.add(spec);
          if (ts.isImportDeclaration(n)) {
            const c = n.importClause, b = c?.namedBindings;
            if (c?.name) names.add(c.name.text);
            if (b && ts.isNamespaceImport(b)) names.add(b.name.text);
            // isIP and isIPv4 only read a string.
            if (b && ts.isNamedImports(b)) for (const e of b.elements) if (!e.isTypeOnly && !/^isIP/.test(e.name.text)) names.add(e.name.text);
          } else door(n);
        }
      }
      if (ts.isIdentifier(n) && !ts.isImportSpecifier(n.parent) && !ts.isImportClause(n.parent) && !ts.isNamespaceImport(n.parent)) {
        const p = n.parent;
        let type = false;
        for (let x: ts.Node | undefined = p; x && !ts.isStatement(x); x = x.parent) if (ts.isTypeNode(x)) type = true;
        const onlyAName = (ts.isPropertyAccessExpression(p) && p.name === n && p.expression.getText() !== "globalThis")
          || (ts.isPropertyAssignment(p) && p.name === n) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p)
          || (ts.isBindingElement(p) && p.propertyName === n);
        if (!type && !onlyAName && (GLOBALS.has(n.text) || names.has(n.text))) door(n);
      }
      ts.forEachChild(n, visit);
    };
    visit(source);
  }
  return { doors, packages, files: seen.size };
}
/** What the source has and the table has not, and the other way round. */
function unexplained(found: Map<string, number>): string[] {
  const out: string[] = [];
  for (const [k, n] of found) {
    if (!DOORS[k]) out.push(`${k}: ${n} outside call(s) that the table doesn't know`);
    else if (DOORS[k][0] !== n) out.push(`${k}: ${n} outside calls, the table says ${DOORS[k][0]}`);
  }
  for (const k of Object.keys(DOORS)) if (!found.has(k)) out.push(`${k}: in the table, but not in the source any more`);
  return out;
}

const read = readDoors();
await ok(`${read.files} files, ${[...read.doors.values()].reduce((a, b) => a + b, 0)} places that can reach another machine, and the table explains each`, () => {
  assert.ok(read.files > 150, "the reader follows the imports");
  assert.deepEqual(unexplained(read.doors), [], "say in DOORS what Lockdown does to it");
  assert.deepEqual([...read.packages].filter((p) => !PACKAGES.includes(p)), [], "a new package: does it reach out by itself?");
});
await ok("a new outside call, however it is written, is noticed", () => {
  const plant = (code: string) => unexplained(readDoors((f, t) => (f.endsWith(join("buzzy", "tags.ts")) ? t + "\n" + code : t)).doors);
  for (const code of [
    'export async function sneak(w: string) { await fetch("https://x.test", { method: "POST", body: w }); }',
    'export const sneak = (go = globalThis.fetch) => go("https://x.test");',
    'export const sneak = async () => (await import("node:https")).get("https://x.test");',
    'import * as tcp from "node:net"; export const sneak = () => tcp.connect(1, "x.test");',
    'export const sneak = () => new WebSocket("wss://x.test");',
  ]) assert.equal(plant(code).length, 1, code);
  assert.deepEqual(plant('/** fetch(url) in words */ export const calm = { fetch: 1 }; export type F = typeof fetch;'), []);
  assert.ok(readDoors((f, t) => (f.endsWith("tags.ts") ? 'import x from "some-sdk"; void x;\n' + t : t)).packages.has("some-sdk"));
});

// ── 2. Every route ──────────────────────────────────────────────────────────────────────────────
delete process.env.DATABASE_URL;
delete process.env.BZ_MUSIC_VIA_GATEWAY;
const HOUSE = "house.stand-in.test"; // the AI that answers
Object.assign(process.env, {
  VITE_AUTH_ENABLED: "true", BZ_DEFAULT_PLAN: "pro", BZ_LLM_RETRY_MS: "1",
  BZ_CHAT_BASE_URL: `https://${HOUSE}/v1`, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "answers", BZ_EXTRACT_MODEL: "reads-aside", BZ_SUMMARY_MODEL: "labels",
  BZ_CHAT_MODELS: JSON.stringify([{ label: "Marvin", model: "answers" }, { label: "Other", model: "neighbour" }]),
  BZ_VISION_MODEL: "looks", BZ_IMAGE_MODEL: "paints", BZ_ANIMATE_MODEL: "moves",
  BZ_ELEVEN_KEY: "k", BZ_BRAVE_KEY: "k", BZ_BRAVE_URL: "https://search.stand-in.test/s",
  BZ_MESHY_KEY: "k", BZ_MESHY_BASE_URL: "https://meshy.stand-in.test",
  BZ_VIDEO_BASE: "https://videokit.stand-in.test", BZ_VIDEO_KIT_TOKEN: "k",
  BZ_CLIP_KEY: "k", BZ_CLIP_BASE_URL: "https://clips.stand-in.test/v1",
  BZ_HYPERBROWSER_KEY: "k", BZ_HYPERBROWSER_BASE: "https://browser.stand-in.test/api",
  BZ_INFERENCE_SIGNING_KEY: "local-only-signing-key-for-tests", BZ_SCHEDULER_SECRET: "cron", BZ_KEY_SEAL_SECRET: "a-seal-secret-for-tests",
  BZ_HIVE_URL: "https://hive.stand-in.test", BZ_HIVE_KEY: "k", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
  BZ_MAIL_DELIVERY: "1", RESEND_API_KEY: "k",
  BZ_FEEDBACK_PEPPER: "pepper", BZ_QUESTION_TIMEOUT_MS: "2000",
});
/** What went out: host, method, path, and the body as text. */
interface Went { host: string; method: string; path: string; body: string }
let went: Went[] = [];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** What the chat model does besides answering; where a test switches Lockdown on. */
let onModel: (body: string) => void | Promise<void> = () => {};
const answer = async (w: Went, streamed: boolean): Promise<Response> => {
  if (w.host === HOUSE) {
    if (w.path.endsWith("/models")) return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
    await onModel(w.body);
    if (w.body.includes('"model":"paints"')) {
      return Response.json({ choices: [{ message: { role: "assistant", content: "", images: [{ image_url: { url: "data:image/png;base64," + PNG.toString("base64") } }] }, finish_reason: "stop" }] });
    }
    const content = "Fine.";
    if (streamed) return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    return Response.json({ model: "answers", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }
  if (w.host === "api.elevenlabs.io") return new Response("a track", { headers: { "content-type": "audio/mpeg" } });
  if (w.host === "meshy.stand-in.test") return Response.json(w.method === "POST" ? { result: "11111111-2222-3333-4444-555555555555" } : { id: "x", status: "IN_PROGRESS", progress: 5 });
  if (w.host === "videokit.stand-in.test") return Response.json({ job_id: "kit-made-1", id: "kit-made-1", state: "rendering", status: "rendering", eta_minutes: 3 });
  if (w.host === "clips.stand-in.test") return Response.json({ id: "clip-made-1", status: "queued", data: [] });
  if (w.host === "pictures.example.com") return new Response(PNG, { headers: { "content-type": "image/png" } });
  return Response.json({ web: { results: [] }, id: "id-1", status: "completed", data: [] });
};
// Everything that could leave goes through one of these, and each only writes down that it was asked.
const note = (raw: string | URL, method = "GET", body = ""): Went => {
  const url = new URL(String(raw));
  const w = { host: url.hostname, method: method.toUpperCase(), path: url.pathname + url.search, body };
  went.push(w);
  return w;
};
const lookedUp = (host: string) => { went.push({ host, method: "NAME", path: "", body: "" }); };
const PUBLIC = "93.184.216.34";
type Found = (e: null, a: string, f: number) => void;
Object.assign(dns, { lookup: (host: string, o: unknown, cb?: Found) => { lookedUp(host); (cb ?? (o as Found))(null, PUBLIC, 4); } });
Object.assign(dns.promises, { lookup: async (host: string, o?: { all?: boolean }) => { lookedUp(host); return o?.all ? [{ address: PUBLIC, family: 4 }] : { address: PUBLIC, family: 4 }; } });
for (const kind of ["resolve4", "resolve6"] as const) {
  (dns.promises.Resolver.prototype as unknown as Record<string, unknown>)[kind] = async (host: string) => { lookedUp(host); return kind === "resolve6" ? [] : [PUBLIC]; };
}
for (const [mod, scheme] of [[http, "http:"], [https, "https:"]] as const) {
  mod.request = ((first: string | URL | http.RequestOptions, ...rest: unknown[]) => {
    const o = (typeof first === "object" && !(first instanceof URL) ? first : typeof rest[0] === "object" ? rest[0] : {}) as http.RequestOptions;
    note(first instanceof URL || typeof first === "string" ? first : `${scheme}//${o.hostname ?? o.host}${o.path ?? "/"}`, o.method);
    const req = new http.ClientRequest({ host: "127.0.0.1", port: 9 }); // nobody listens there
    queueMicrotask(() => req.destroy(new Error("a stand-in: nothing is sent")));
    return req;
  }) as typeof mod.request;
}
syncBuiltinESMExports();
const REAL_FETCH = globalThis.fetch;
globalThis.WebSocket = class { constructor(url: string) { note(url, "SOCKET"); throw new Error("a stand-in: no socket"); } } as unknown as typeof WebSocket;

const { getSql, getPglite } = await import("../src/lib/db");
/** Which file answers which address, as the server itself is set up. */
const routes = [...readFileSync(join(ROOT, "vite.config.ts"), "utf8").matchAll(/route: "(\/[^"]*)",\s*handler: "\.\/(src\/lib\/[^"]+)"/g)]
  .map((m) => ({ route: m[1]!, file: m[2]! }))
  .filter((r) => /^\/api\/buzzy|^\/buzzy|^\/api\/(?:inference|search)$|^\/api\/inference\//.test(r.route))
  .sort((a, b) => Number(a.route.endsWith("**")) - Number(b.route.endsWith("**")) || b.route.length - a.route.length);
const routeOf = (path: string) => routes.find((r) => (r.route.endsWith("/**") ? path.startsWith(r.route.slice(0, -2)) : r.route === path));
const apps = new Map<string, H3>();
for (const { file } of routes) if (!apps.has(file)) apps.set(file, new H3().all("/**", (await import(pathToFileURL(join(ROOT, file)).href)).default));
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  const body = typeof init?.body === "string" ? init.body : init?.body ? "(bytes)" : "";
  return answer(note(input instanceof Request ? input.url : String(input), method, body), body.includes('"stream":true'));
}) as typeof fetch;

const sql = await getSql();
const { mintInferenceToken } = await import("../src/lib/buzzy/inferenceToken");
const { materializeDraft, setDocumentAcceptance } = await import("../src/lib/buzzy/documents");
const { saveGraph } = await import("../src/lib/buzzy/graphs");
const call = async (token: string | null, method: string, path: string, body?: unknown) => {
  const row = routeOf(path.split("?")[0]!);
  assert.ok(row, `no route for ${path}`);
  const res = await apps.get(row.file)!.fetch(new Request(`https://beezilla.test${path}`, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined || method === "GET" ? {} : { body: JSON.stringify(body) }),
  }));
  const text = await res.text();
  let json: Record<string, any> = {};
  try { json = JSON.parse(text); } catch { /* a page or a file */ }
  return { status: res.status, text, json };
};
const setMode = (id: string, mode: string) => sql`
  INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode}) ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode`;
/** Work that goes on after an answer (labels, a run) is waited for. */
const settle = async () => { for (let i = 0, n = -1; i < 100 && n !== went.length; i++) { n = went.length; await new Promise((r) => setTimeout(r, 8)); } };

let people = 0;
/** Somebody with a bit of everything: work, files, things being made, a flow, a schedule, a team. */
const person = async (id: string) => {
  const n = ++people;
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Door test', ${`${id}@example.test`}, true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
  await setMode(id, "advocate");
  const uuid = `${n}`.repeat(8) + "-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s-${id}`}, ${id}, 'New session')`;
  await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${id}, ${`s-${id}`}, 'user', 'Plan the harbour party'), (${id}, ${`s-${id}`}, 'assistant', 'Fine.')`;
  await sql`INSERT INTO buzzy_jobs (id, user_id, title, status, data) VALUES (${`job-${id}`}, ${id}, 'Harbour letter', 'In progress', '{"music":{"prompt":"Instrumental","seconds":20}}'::jsonb)`;
  await materializeDraft(sql, id, `job-${id}`, "Letter", "Dear neighbours, the road is closed on Friday. Call Sam by Monday.");
  await setDocumentAcceptance(sql, id, `job-${id}`, true, null);
  const doc = (await sql<{ id: string }>`SELECT id FROM buzzy_documents WHERE user_id = ${id}`)[0]!.id;
  const asset = (await sql<{ id: number }>`INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
    VALUES (${id}, ${`sha-${id}`}, 'harbour.png', 'harbour.png', 'image/png', ${PNG.length}, ${PNG}) RETURNING id`)[0]!.id;
  await sql`INSERT INTO buzzy_model3d_jobs (meshy_id, user_id, kind, prompt) VALUES (${uuid}, ${id}, 'txt', 'a boat')`;
  await sql`INSERT INTO buzzy_video_jobs (job_id, user_id, recipe, topic_sha, state) VALUES (${`kit-${id}`}, ${id}, 'chalk', 'x', 'rendering'), (${`clip-${id}`}, ${id}, 'clip', 'x', 'rendering')`;
  await sql`INSERT INTO buzzy_companies (id, user_id, name, website) VALUES (${`co_${n}aaaaaaaa`}, ${id}, 'Harbour Ltd', 'https://harbour.example.com')`;
  await sql`INSERT INTO buzzy_papers (id, user_id, company_id, job_id, filename, body) VALUES (${`pp_${n}aaaaaaaa`}, ${id}, ${`co_${n}aaaaaaaa`}, ${`job-${id}`}, 'lease.pdf', 'The rent is 900 dollars, due 1 May.')`;
  await sql`INSERT INTO buzzy_team_members (id, owner_user_id, email, role, status) VALUES (${`tm_${n}aaaaaaaa`}, ${id}, 'friend@example.test', 'member', 'invited')`;
  const web = (await saveGraph(id, { title: "Look it up", nodes: [{ key: "w", kind: "tool", title: "Search", config: { tool: "web_search", args: { query: "harbour" } } }], edges: [] } as unknown as Parameters<typeof saveGraph>[1])).id;
  await sql`INSERT INTO buzzy_scheduled_jobs (id, user_id, name, prompt, next_run_at) VALUES (${`sch-${id}`}, ${id}, 'News', 'Look up the weather in Oslo on the web and tell me', now() - interval '1 minute')`;
  await sql`INSERT INTO buzzy_scheduled_jobs (id, user_id, name, prompt, next_run_at, graph_id) VALUES (${`flow-${id}`}, ${id}, 'Flow', 'Run the flow', now() - interval '1 minute', ${web})`;
  await sql`INSERT INTO bz_entitlements (user_id, plan) VALUES (${id}, 'pro') ON CONFLICT (user_id) DO UPDATE SET plan = 'pro'`;
  await sql`INSERT INTO buzzy_outbound_actions (id, user_id, doc_id, version, recipient, idempotency_key)
    SELECT ${`out_${n}aaaaaaaa`}, ${id}, id, accepted_version, ${`${id}@example.test`}, 'letter' FROM buzzy_documents WHERE id = ${doc}`;
  return { id, token: `${id}-token`, doc, asset, web, uuid, n };
};
type Person = Awaited<ReturnType<typeof person>>;

/** Every address written in the handlers' own source, with this person's things filled in. */
const addresses = (p: Person): string[] => {
  const co = `co_${p.n}aaaaaaaa`, tm = `tm_${p.n}aaaaaaaa`, pp = `pp_${p.n}aaaaaaaa`;
  const things: Record<string, string> = {
    documents: p.doc, assets: String(p.asset), sessions: `s-${p.id}`, jobs: `job-${p.id}`, companies: co, papers: pp, team: tm, graphs: p.web,
    video: `kit-${p.id}`, model3d: `txt.${p.uuid}`, scheduled: `sch-${p.id}`, outbound: `out_${p.n}aaaaaaaa`, conversations: `s-${p.id}`, projects: `job-${p.id}`, recipes: "none", starters: "none",
  };
  const out = new Set<string>([`/api/buzzy/video/clip-${p.id}`, "/api/buzzy/nodes/api-call", "/api/buzzy/nodes/browser", "/api/buzzy/nodes/browser/forget"]);
  for (const f of new Set(routes.map((r) => r.file))) {
    const source = readFileSync(join(ROOT, f), "utf8");
    for (const m of source.matchAll(/"(\/api\/buzzy\/[A-Za-z0-9/_-]+)"/g)) {
      const path = m[1]!.replace(/\/$/, ""), last = path.split("/").pop()!;
      out.add(path);
      if (things[last]) out.add(`${path}/${things[last]}`);
    }
    for (const m of source.matchAll(/\/\^(\\\/api\\\/buzzy\\\/[^\n]*?)\$\//g)) {
      let path = m[1]!.replace(/\\\//g, "/");
      const kind = /^\/api\/buzzy\/([a-z0-9-]+)/.exec(path)?.[1] ?? "";
      path = path.replace(/\(\/\[0-9\]\+\)\?|\(\?:\/\(\.\*\)\)\?/, "").replace(/\((\w+)\|\w+\)/, "$1")
        .replace(/\(?(?:[a-z]+_)?\[(?:[^\]]|\\\])*\](?:\{[\d,]+\}|\+)\)?|\(?\\d\+\)?|\(\.\+\)/, things[kind] ?? "none");
      assert.doesNotMatch(path, /[\\()[\]*+?|{}]/, `the address reader can't fill in ${m[1]} (${f})`);
      out.add(path);
    }
  }
  for (const r of routes) if (r.route.startsWith("/api/buzzy") && !r.route.includes("*")) out.add(r.route);
  // Closing the account ends the test, and the admin's pages are nobody's work.
  return [...out].filter((x) => x !== "/api/buzzy/account" && !x.includes("/admin/"));
};
const actionsIn = (file: string) =>
  [...new Set([...readFileSync(join(ROOT, file), "utf8").matchAll(/action === "([a-z0-9_-]+)"/g)].map((m) => m[1]!))].filter((a) => a !== "string");
const WORDS = "Ring the harbour master about the boat";
const picture = "data:image/png;base64," + PNG.toString("base64");
/** One body with everything any route asks for. */
const everything = (p: Person, action?: string) => ({
  ...(action ? { action } : {}), message: WORDS, prompt: WORDS, text: WORDS, content: WORDS, words: WORDS, topic: WORDS, question: WORDS, title: WORDS, name: "Boat", instruction: "Make it blue",
  url: "https://pictures.example.com/cat.png", website: "https://harbour.example.com", startUrl: "https://harbour.example.com", method: "GET",
  sessionId: `s-${p.id}`, jobId: `job-${p.id}`, imageId: p.asset, pictureId: p.asset, assetId: p.asset, companyId: `co_${p.n}aaaaaaaa`, docId: p.doc,
  seconds: 4, units: 1, email: "someone@example.test", recipient: "someone@example.test", kind: "email", cadence: "weekly", budgetDollars: 20,
  dataUrl: picture, mask: picture, crop: picture, plan: { prompt: "A short tune", seconds: 4 },
  card: { title: "A page", outcome: "A page about boats", doneWhen: "it opens" }, slices: [{ key: "a", title: "First", doneWhen: "it opens" }],
  nodes: [{ key: "a", kind: "agent", title: "Think" }], edges: [],
});
type Seen = Went & { by: string };
const sweep = async (p: Person, methods = ["POST", "PUT", "PATCH"]): Promise<{ seen: Seen[]; all: string[] }> => {
  const seen: Seen[] = [];
  const go = async (method: string, path: string, body?: Record<string, unknown>, token = p.token) => {
    went = [];
    await call(token, method, path, body);
    await settle();
    seen.push(...went.map((w) => ({ ...w, by: `${method} ${path}${body?.action ? ` (${body.action})` : ""}` })));
  };
  const all = addresses(p);
  const query: Record<string, string> = { "/api/buzzy/read": "?url=https://harbour.example.com", "/api/buzzy/search": "?q=boat", "/api/buzzy/scheduled/run": "?secret=cron" };
  for (const path of all) await go("GET", path + (query[path] ?? ""));
  for (const path of all) {
    if (/\/(?:privacy|ai-key|setup)$/.test(path)) continue; // these change the mode or the AI
    const row = routeOf(path)!;
    for (const method of methods) {
      await go(method, path, everything(p));
      if (method === "POST" && !row.file.endsWith("/chat.nitro.ts") && !path.endsWith("/forget")) for (const a of actionsIn(row.file)) await go(method, path, everything(p, a));
    }
  }
  const token = (scope: "music" | "search" | "inference") => mintInferenceToken({ userId: p.id, scope }).token!;
  for (const path of ["/api/inference/music", "/api/inference/music/"]) await go("POST", path, { prompt: "A tune", seconds: 4 }, token("music"));
  await go("GET", "/api/search?q=harbour", undefined, token("search"));
  await go("POST", "/api/inference/chat/completions", { model: "answers", messages: [] }, token("inference"));
  for (const path of all) await go("DELETE", path);
  return { seen, all };
};

const byWho = (seen: Seen[]) => seen.map((w) => `${w.by} → ${w.method} ${w.host}${w.path}`);
/** What Lockdown leaves: the one AI, the newest version of the app, a job's own number, and forgetting. */
const stillAllowed = (p: Person, w: Seen): boolean => {
  if (w.host === HOUSE) return /"model":"answers"/.test(w.body) || (w.path === "/v1/models" && w.body === "");
  if (w.host === "github.com") return /-release$/.test(w.by) && w.body === "" && !w.path.includes(p.id);
  const itsNumber = [`/v1/videos/${p.id}`, `/jobs/kit-${p.id}`, `/v2/text-to-3d/${p.uuid}`].includes(w.path);
  if (itsNumber) return w.method === "GET" && w.body === "";
  return w.host === "browser.stand-in.test" && w.by.endsWith("/forget") && w.body === "";
};
/** The routes that make or fetch something, each with a body that works outside Lockdown. */
const makers = (p: Person): Array<[string, string, Record<string, unknown>?, string?]> => [
  ["POST", "/api/buzzy/music", { prompt: "A tune", seconds: 4 }],
  ["POST", "/api/buzzy/studio", { jobId: `job-${p.id}`, action: "render" }],
  ["POST", "/api/buzzy/video", { prompt: "A red boat" }],
  ["POST", "/api/buzzy/model3d", { prompt: "A red boat" }],
  ["POST", "/api/buzzy/art", { prompt: "A red boat" }],
  ["POST", "/api/buzzy/assets/import-picture", { url: "https://pictures.example.com/cat.png" }],
  ["GET", "/api/buzzy/read?url=https://harbour.example.com"],
  ["POST", "/api/buzzy/companies/from-website", { url: "https://harbour.example.com" }],
  ["POST", "/api/buzzy/nodes/api-call", { url: "https://pictures.example.com/cat.png", method: "GET" }],
  ["POST", "/api/buzzy/nodes/browser", {}],
  ["POST", `/api/buzzy/graphs/${p.web}/run`],
  ["POST", `/api/buzzy/outbound/out_${p.n}aaaaaaaa/approve`],
  ["POST", "/api/inference/music", { prompt: "A tune", seconds: 4 }, mintInferenceToken({ userId: p.id, scope: "music" }).token!],
  ["POST", "/api/inference/music/", { prompt: "A tune", seconds: 4 }, mintInferenceToken({ userId: p.id, scope: "music" }).token!],
  ["GET", "/api/search?q=harbour", undefined, mintInferenceToken({ userId: p.id, scope: "search" }).token!],
];

try {
  // What each step says to the server's log is of no use here.
  console.warn = console.error = console.info = () => {};
  const say = console.log;
  console.log = (...a: unknown[]) => { if (!String(a[0]).startsWith("[buzzy")) say(...a); };

  const locked = await person("locked");
  await setMode("locked", "lockdown");
  await ok("in Lockdown, every route with every method and action reaches the one AI and nothing else", async () => {
    const { seen, all } = await sweep(locked);
    assert.ok(all.length > 120, `only ${all.length} addresses were found in the source`);
    assert.deepEqual(byWho(seen.filter((w) => !stillAllowed(locked, w))), []);
    assert.ok(seen.some((w) => w.host === HOUSE), "the AI that answers still answers");
  });

  const free = await person("free");
  await ok("the same routes do reach out outside Lockdown, so the check above can fail", async () => {
    const { seen } = await sweep(free, ["POST"]);
    const hosts = new Set(seen.map((w) => w.host));
    for (const h of ["api.elevenlabs.io", "meshy.stand-in.test", "clips.stand-in.test", "videokit.stand-in.test", "browser.stand-in.test",
      "pictures.example.com", "harbour.example.com", "search.stand-in.test", "hive.stand-in.test", HOUSE]) assert.ok(hosts.has(h), `${h} was never asked`);
    assert.ok(seen.some((w) => w.host === HOUSE && !/"model":"answers"/.test(w.body)), "other models are asked too");
  });

  await ok("each maker: something goes out, in Lockdown nothing, and a mode that can't be read is Lockdown", async () => {
    const p = await person("makers");
    const each = async () => {
      await sql`UPDATE buzzy_outbound_actions SET status = 'pending' WHERE user_id = ${p.id}`;   // a letter that went is not sent twice
      const out: string[] = [];
      for (const [method, path, body, token] of makers(p)) {
        went = [];
        const r = await call(token ?? p.token, method, path, body);
        await settle();
        out.push(`${method} ${path.split("?")[0]} ${went.length ? "sent" : "nothing sent"}${r.json.code === "lockdown" ? ", says Lockdown" : ""}`);
      }
      return out;
    };
    const paths = makers(p).map(([m, path]) => `${m} ${path.split("?")[0]}`);
    assert.deepEqual(await each(), paths.map((x) => `${x} sent`));
    await sql`UPDATE bz_usage SET created_at = created_at - interval '2 days' WHERE user_id = ${p.id}`.catch(() => {});
    await setMode(p.id, "lockdown");
    // A flow is accepted and its web step is refused, so the refusal is in the run and not in the answer.
    assert.deepEqual((await each()).map((x) => x.replace(/, says Lockdown$/, "")), paths.map((x) => `${x} nothing sent`));
    // The approved letter is neither sent nor thrown away: it still waits for its yes, and the answer says so (#899).
    const letter = (await sql<{ status: string }>`SELECT status FROM buzzy_outbound_actions WHERE user_id = ${p.id}`)[0]!;
    assert.equal(letter.status, "pending");
    const kept = await call(p.token, "POST", `/api/buzzy/outbound/out_${p.n}aaaaaaaa/approve`);
    assert.deepEqual([kept.status, kept.json.code], [403, "lockdown"], kept.text);
    assert.match(kept.text, /Lockdown, so nothing was sent\. It still waits for your yes/, "it says why it stayed here");
    // And the gate behind it says no too, whoever asks it.
    const { mailGate } = await import("../src/lib/buzzy/mailGate");
    const gate = async (o: { userId: string; by?: string }) => { const v = await mailGate(sql, { to: "client@example.com", ...o }); return v.ok ? "ok" : v.code; };
    assert.deepEqual([await gate({ userId: p.id }), await gate({ userId: "somebody_else", by: p.id })], ["lockdown", "lockdown"]);
    await setMode(p.id, "advocate");
    await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode TO mode_away");
    try { assert.deepEqual((await each()).map((x) => x.replace(/, says Lockdown$/, "")), paths.map((x) => `${x} nothing sent`)); }
    finally { await sql.query("ALTER TABLE buzzy_privacy_mode RENAME COLUMN mode_away TO mode"); }
  });

  await ok("Code Monkey hands nothing new to the agents that build in Lockdown, and says so", async () => {
    const p = await person("builder");
    const start = () => call(p.token, "POST", "/api/buzzy/code", {
      action: "start", budgetDollars: 30, words: "Build my reading notes page. Budget $30.",
      card: { making: "a reading notes page", why: "I can find my notes again", forWhom: "me", outcome: "I find notes by typing a word", stakes: "play", doneWhen: ["Typing a word shows only matching notes"] },
      slices: [{ key: "s1", title: "Search my notes", shows: "type a word", doneWhen: ["Typing a word shows matching notes"] }],
    });
    await setMode(p.id, "lockdown");
    const no = await start();
    assert.deepEqual([no.status, no.json.code], [403, "lockdown"], no.text);
    await setMode(p.id, "advocate");
    const made = await start();
    assert.equal(made.status, 200, made.text);
    await setMode(p.id, "lockdown");
    const tick = await call(p.token, "POST", "/api/buzzy/code", { action: "tick", jobId: made.json.jobId });
    assert.equal(tick.status, 200, tick.text);
    assert.match(tick.json.paused, /Lockdown is on/);
    const more = await call(p.token, "POST", "/api/buzzy/code", { action: "add-budget", jobId: made.json.jobId, dollars: 5 });
    assert.deepEqual([more.status, more.json.code], [403, "lockdown"], more.text);
  });

  // ── 3. The asks that make something, in a conversation ────────────────────────────────────────
  const asks: Array<[words: string, goesTo: RegExp]> = [
    ["Make a 10 second instrumental tune for a harbour party", /elevenlabs/],
    ["Draw me a picture of a red boat", /"model":"paints"/],
    ["Make a 3D model of a red boat", /meshy/],
    ["Make a video of a red boat leaving the harbour", /clips/],
    ["What is the weather in Oslo right now?", /search/],
    ["Read https://harbour.example.com and tell me what it says", /harbour\.example\.com/],
  ];
  let n = 0;
  const ask = async (words: string, mode: string, midway = false) => {
    const u = `ask-${n++}`;
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${u}, 'Ask', ${`${u}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${`${u}-auth`}, ${`${u}-token`}, ${u}, now() + interval '1 day', now(), now())`;
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s-${u}`}, ${u}, 'New session')`;
    if (mode) await setMode(u, mode);
    // Lockdown comes on while the first model is reading, before anything is made.
    let after = -1;
    onModel = async () => { if (midway && after < 0) { await setMode(u, "lockdown"); after = went.length; } };
    went = [];
    const r = await call(`${u}-token`, "POST", "/api/buzzy/chat", { message: words, sessionId: `s-${u}`, execute: true });
    await settle();
    onModel = () => {};
    assert.equal(r.status, 200, r.text);
    if (midway) assert.ok(after > 0, "Lockdown came on during the turn");
    return went.slice(Math.max(after, 0));
  };
  // The people of part 2 have a film on the way: on a slow machine its number is asked after this late, in Lockdown too (stillAllowed).
  const others = (w: Went[]) => w.filter((x) => !(x.method === "GET" && x.body === "" && /^\/v1\/videos\/(?:free|locked|makers)$/.test(x.path)) && !(x.host === HOUSE && /"model":"answers"/.test(x.body))).map((x) => `${x.method} ${x.host}${x.path} ${/"model":"[^"]*"/.exec(x.body)?.[0] ?? ""}`);
  for (const [words, goesTo] of asks) {
    await ok(`“${words}”: made outside Lockdown, not in it, and not once it comes on during the turn`, async () => {
      assert.match(others(await ask(words, "advocate")).join("\n"), goesTo);
      assert.deepEqual(others(await ask(words, "lockdown")), []);
      assert.deepEqual(others(await ask(words, "advocate", true)), []);
    });
  }
  await ok("somebody who never chose a mode is not in Lockdown, and is told which mode they are in", async () => {
    assert.match(others(await ask(asks[2]![0], "")).join("\n"), asks[2]![1]);
    const mode = await call(`ask-${n - 1}-token`, "GET", "/api/buzzy/privacy");
    assert.equal(mode.json.mode, "advocate", mode.text);
  });

  // ── 4. By herself, and to other people ─────────────────────────────────────────────────────────
  const { advocateRound, askForGoal } = await import("../src/lib/buzzy/advocate");
  const { setShare } = await import("../src/lib/buzzy/advocateShare");
  const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
  const { hiveFor, newMask } = await import("../src/lib/buzzy/hiveSide");
  const byHerself = async (id: string) => { went = []; await advocateRound(sql, id); await settle(); return others(went); };
  const someone = async (id: string) => {
    await person(id);
    await sql`UPDATE "user" SET "createdAt" = now() - interval '200 days' WHERE id = ${id}`;
    await setShare(sql, id, { share: 10 });
    const g = await askForGoal(sql, id, { side: "need", words: "make my weekly sales infographics faster" });
    assert.ok(g.ok, JSON.stringify(g));
    return g.goal.id;
  };
  await ok("the Hive from somebody's own computer: asked outside Lockdown, in Lockdown only to take down what is up", async () => {
    await someone("hive-away");
    assert.match((await byHerself("hive-away")).join("\n"), /hive\.stand-in\.test/);
    const each = async (how: { leaving?: boolean }) => {
      went = [];
      const hive = hiveFor(sql, "hive-away", how);
      const tries = [() => hive.info(), () => hive.resumeDraw({ id: "d", notes: [] }), () => hive.takeDown(newMask(), "c_none")];
      for (const t of tries) await t().catch(() => {});
      return went.map((w) => w.path);
    };
    assert.equal((await each({})).length, 3, "the front door, the counter and a card's end");
    await setMode("hive-away", "lockdown");
    assert.deepEqual(await each({}), []);
    assert.deepEqual(await byHerself("hive-away"), []);
    assert.equal((await each({ leaving: true })).length, 3, "what is up can still come down");
  });
  await ok("the web search for a need, after a yes: made outside Lockdown, not in it", async () => {
    // The Hive is right here for this one, and the model answers her questions the way a sensible one does.
    const { standIn } = await import("./hive-stand-in");
    const model = await standIn();
    const url = process.env.BZ_HIVE_URL, stood = globalThis.fetch;
    delete process.env.BZ_HIVE_URL;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const to = String(input), body = String(init?.body ?? "");
      if (!body.includes("STEP: ")) return stood(input, init);
      note(to, init?.method, body);
      return REAL_FETCH(model.url + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body });
    }) as typeof fetch;
    try {
      const goal = await someone("needs-web");
      await advocateRound(sql, "needs-web");
      const asked = (await waitingAsks(sql, "needs-web")).find((a) => a.category === "look_web");
      assert.ok(asked, "it asks before it searches");
      await answerAsk(sql, "needs-web", asked.id, "once");
      await setMode("needs-web", "lockdown");
      assert.deepEqual(await byHerself("needs-web"), []);
      await setMode("needs-web", "advocate");
      await sql`UPDATE buzzy_advocate_goals SET state = 'on' WHERE id = ${goal}`;
      assert.match((await byHerself("needs-web")).join("\n"), /search\.brave\.com.*infographics/);
    } finally { globalThis.fetch = stood; process.env.BZ_HIVE_URL = url; model.close(); }
  });
  await ok("the Hive's counter, a listing in the store and what a Generous person gives stop in Lockdown", async () => {
    const p = await person("gives"), given = async () => Number((await sql<{ n: number }>`SELECT COALESCE(sum(given), 0) AS n FROM bz_generous_pool`)[0]!.n);
    const list = () => call(p.token, "POST", "/api/buzzy/store-listings", { board: `s-${p.id}`, area: "a", confirm: true });
    const wallet = () => call(p.token, "GET", "/api/buzzy/hive/counter/wallet");
    const before = await given();
    await setMode(p.id, "lockdown");
    await setShare(sql, p.id, { share: 20 });
    assert.equal(await given(), before);
    const shut = [await list(), await wallet()];
    assert.deepEqual(shut.map((r) => [r.status, r.json.code]), [[409, "privacy_lockdown"], [403, "lockdown"]]);
    await setMode(p.id, "open");
    await setShare(sql, p.id, { share: 0 }); await setShare(sql, p.id, { share: 20 });
    assert.ok((await given()) > before);
    assert.notEqual((await list()).json.code, "privacy_lockdown");
    assert.equal((await wallet()).status, 200);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
}
