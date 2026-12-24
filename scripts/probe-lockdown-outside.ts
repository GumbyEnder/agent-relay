// Every BeeZilla page in a real browser, and every request it makes to another website.
//
// The real page handler and the real API answer from this checkout, over a database with one person's
// work in it. That work is full of addresses on other websites: pictures in a reply, on the board, in
// a document, in a project, as proof of an agent's work. In Lockdown no page may ask for one of them,
// and nothing may be counted. In Advocate, and signed out, it prints what does load.
// Requests to other websites are written down and stopped: nothing leaves.
//   npx tsx scripts/probe-lockdown-outside.ts        (CHROME_BIN=… for another Chromium)
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { H3 } from "h3";
import { chromium, type Browser } from "playwright";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
delete process.env.DATABASE_URL;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:9/v1"; // nobody answers: no page may need a model to open
process.env.BZ_CHAT_KEY = "k";
process.env.BZ_KEY_SEAL_SECRET = "a-seal-secret-for-the-probe";

let failures = 0;
const check = (name: string, cond: boolean, detail: unknown = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  (" + (typeof detail === "string" ? detail : JSON.stringify(detail)) + ")"}`);
  if (!cond) failures++;
};

const { getSql, getPglite } = await import("../src/lib/db");
const sql = await getSql();
const { getSessionUserFromHeaders } = await import("../src/lib/auth/verify.server");
const { materializeDraft, setDocumentAcceptance } = await import("../src/lib/buzzy/documents");
const routes = [...readFileSync(join(ROOT, "vite.config.ts"), "utf8").matchAll(/route: "(\/[^"]*)",\s*handler: "\.\/(src\/lib\/[^"]+)"/g)]
  .map((m) => ({ route: m[1]!, file: m[2]! })).filter((r) => /^\/(?:api\/)?buzzy/.test(r.route))
  .sort((a, b) => Number(a.route.endsWith("**")) - Number(b.route.endsWith("**")) || b.route.length - a.route.length);
const apps = new Map<string, H3>();
for (const { file } of routes) if (!apps.has(file)) apps.set(file, new H3().all("/**", (await import(pathToFileURL(join(ROOT, file)).href)).default));

/** The website, as small as it can be: files from public/, then the same routes as vite.config.ts. Who asks is the cookie `who`. */
const TYPES: Record<string, string> = { ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const file = join(ROOT, "public", url.pathname);
  if (TYPES[extname(file)] && file.startsWith(join(ROOT, "public")) && existsSync(file) && statSync(file).isFile()) {
    res.writeHead(200, { "content-type": TYPES[extname(file)]! }).end(readFileSync(file));
    return;
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const who = /(?:^|;\s*)who=([\w-]+)/.exec(headers.get("cookie") ?? "")?.[1];
  // A session cookie by name, so the page handler sees somebody signed in; the token goes as a bearer.
  if (who) { headers.set("authorization", `Bearer ${who}-token`); headers.set("cookie", "probe_session_token=1"); }
  if (url.pathname.startsWith("/api/auth/get-session")) {
    const user = who ? await getSessionUserFromHeaders(headers) : null;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(user ? { user: { ...user, name: "Probe" }, session: { id: "s" } } : null));
    return;
  }
  const row = routes.find((r) => (r.route.endsWith("/**") ? url.pathname.startsWith(r.route.slice(0, -2)) : r.route === url.pathname));
  if (!row) { res.writeHead(404).end("{}"); return; }
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    const answer = await apps.get(row.file)!.fetch(new Request(url, { method: req.method, headers, redirect: "manual", ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
    res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
  } catch (e) { res.writeHead(500).end(String(e)); }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const out = (where: string, name = "p.png") => `https://${where}.example.com/${name}`;
/** Somebody whose work names other websites everywhere it can. */
const person = async (id: string, mode: string) => {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Probe', ${`${id}@example.test`}, true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
  await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${mode})`;
  const reply = `Here it is.\n\n![The boat](${out("reply")})\n\n<img src="${out("reply-html")}">\n\n[the harbour](${out("reply-link", "")})\n\nhttps://bare.example.com/p.png`;
  await sql`INSERT INTO buzzy_sessions (id, user_id, title, summary) VALUES (${`s-${id}`}, ${id}, 'Harbour', ${reply})`;
  await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, job_id, role, content) VALUES (${id}, ${`s-${id}`}, ${`job-${id}`}, 'user', ${`Look at ${out("said")}`}), (${id}, ${`s-${id}`}, ${`job-${id}`}, 'assistant', ${reply})`;
  const data = {
    image: { url: out("job-image"), name: "p.png", type: "image/png" },
    artifacts: ["image", "video", "audio", "model"].map((kind) => ({ kind, id: kind, url: out(`job-${kind}`, kind), name: kind, bytes: 5, type: kind === "model" ? "model/gltf-binary" : `${kind}/x` })),
    sources: [{ kind: "reference", label: "A picture", url: out("job-source") }], music: { prompt: "x", seconds: 4 },
    codeMonkey: undefined,
  };
  await sql`INSERT INTO buzzy_jobs (id, user_id, title, status, data) VALUES (${`job-${id}`}, ${id}, 'Harbour', 'Deliverable ready', ${JSON.stringify(data)}::jsonb)`;
  await materializeDraft(sql, id, `job-${id}`, "Harbour", `# Harbour\n\n![boat](${out("document")})\n\n<img src="${out("document-html")}">\n\nMore at ${out("document-link", "")}`);
  await setDocumentAcceptance(sql, id, `job-${id}`, true, null);
  const doc = (await sql<{ id: string }>`SELECT id FROM buzzy_documents WHERE user_id = ${id}`)[0]!.id;
  await sql`INSERT INTO buzzy_companies (id, user_id, name, website, one_liner) VALUES (${`co_${id}0000`}, ${id}, 'Harbour Ltd', ${out("company", "")}, 'Boats')`;
  await sql`INSERT INTO buzzy_agents (id, user_id, name, creature, image) VALUES (${`ag_${id}`}, ${id}, 'Otto', 'otter', ${out("agent")})`.catch(() => {});
  const state = { v: 1, links: [], view: { x: 0, y: 0, z: 1 }, cards: [
    { id: "pic", kind: "image", title: "A cat", url: out("board"), x: 0, y: 0 },
    { id: "dropped", kind: "link", title: "", url: out("board-link"), x: 0, y: 300 },
    { id: "song", kind: "track", title: "s.mp3", url: out("board-song", "s.mp3"), x: 0, y: 600 },
    { id: "film", kind: "video", title: "f.mp4", url: out("board-film", "f.mp4"), x: 300, y: 600 },
    { id: "note", kind: "note", title: "Note", text: reply, x: 300, y: 0 },
  ] };
  const saved = await fetch(`${origin}/api/buzzy/whiteboards/s-${id}`, { method: "PUT", headers: { cookie: `who=${id}`, "content-type": "application/json" }, body: JSON.stringify({ state, baseRev: 0 }) });
  check(`${id}: the board was saved`, saved.ok, await saved.text());
  return { id, doc };
};

const pagesSource = readFileSync(join(ROOT, "src/lib/buzzy/pages.nitro.ts"), "utf8");
const names = [.../const PAGES = new Set\(\[([^\]]+)\]/.exec(pagesSource)![1]!.matchAll(/"([\w-]+)"/g), ...pagesSource.matchAll(/PAGES\.add\("([\w-]+)"\)/g)].map((m) => m[1]!);
/** Every page, plain and opened on this person's work. */
const visits = (p?: { id: string; doc: string }) => [
  ...names.map((n) => `/buzzy/${n}`),
  ...(p ? ["talk", "project", "library", "studio", "sketch", "infographic"].map((n) => `/buzzy/${n}?job=job-${p.id}`) : []),
  ...(p ? [`/buzzy/talk#open=s-${p.id}`, `/buzzy/library?doc=${p.doc}`, "/buzzy/library?view=files"] : []),
];

interface Asked { page: string; url: string; kind: string }
async function visit(browser: Browser, who: string | null, paths: string[]): Promise<{ asked: Asked[]; opened: number; held: number; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  if (who) await context.addCookies([{ name: "who", value: who, url: origin }]);
  const asked: Asked[] = [], errors: string[] = [];
  let opened = 0, held = 0;
  await context.route((u) => u.origin !== origin && /^https?:$/.test(u.protocol), (r) => r.abort());
  const one = async (path: string) => {
    const page = await context.newPage();
    page.on("request", (r) => { const u = r.url(); if (!u.startsWith(origin) && !/^(?:data|blob|about|chrome-error):/.test(u)) asked.push({ page: path, url: u, kind: r.resourceType() }); });
    page.on("websocket", (w) => { if (!w.url().startsWith(origin.replace("http", "ws"))) asked.push({ page: path, url: w.url(), kind: "socket" }); });
    page.on("pageerror", (e) => errors.push(`${path}: ${e.message}`));
    const answer = await page.goto(origin + path, { waitUntil: "load", timeout: 30_000 }).catch(() => null);
    if (answer && answer.status() < 400) opened++;
    await page.waitForTimeout(500);
    // The board of the conversation, and everything further down: pictures there load only when they come into view.
    await page.evaluate(async () => {
      const w = window as unknown as { bzOpenBoard?: (on: boolean) => void; bzOpenSession?: (s: { id: string }) => void };
      const conversation = /^#open=(.+)/.exec(location.hash)?.[1];
      if (conversation && w.bzOpenSession) { w.bzOpenSession({ id: conversation }); await new Promise((r) => setTimeout(r, 1000)); }
      if (w.bzOpenBoard) w.bzOpenBoard(true);
      if (conversation) await new Promise((r) => setTimeout(r, 1000));
      for (const el of [document.scrollingElement, ...document.querySelectorAll("main, section, .messages, #messages")]) if (el) { el.scrollTop = 1e6; }
      await new Promise((r) => setTimeout(r, 500));
      return document.querySelectorAll(".bz-held").length;
    }).then((n) => { held += n; }, () => {});
    await page.close();
  };
  const queue = [...paths];
  await Promise.all([1, 2, 3, 4].map(async () => { for (let p = queue.shift(); p; p = queue.shift()) await one(p); }));
  const workers = context.serviceWorkers().length;
  if (workers) errors.push(`${workers} service worker(s)`);
  await context.close();
  return { asked, opened, held, errors };
}
const sites = (asked: Asked[]) => [...new Set(asked.map((a) => `${a.page} → ${new URL(a.url).hostname} (${a.kind})`))].sort();

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ["--no-sandbox"] });
try {
  const locked = await person("locked", "lockdown"), advocate = await person("advocate", "advocate");
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : /./; // a part of the pages, while working on one
  const l = await visit(browser, "locked", visits(locked).filter((v) => only.test(v)));
  const wanted = visits(locked).filter((v) => only.test(v)).length;
  check(`Lockdown: ${wanted} visits open`, l.opened === wanted, `${l.opened} opened`);
  check("Lockdown: no page asks anything of another website", l.asked.length === 0, sites(l.asked));
  check("Lockdown: the board says which pictures it holds back", l.held >= 4 || !only.test("#open="), `${l.held} said so`);
  check("Lockdown: no service worker, no page errors", l.errors.length === 0, l.errors);
  const a = await visit(browser, "advocate", visits(advocate).filter((v) => only.test(v)));
  check("Advocate: pictures on the board do load, so the check above can fail", a.asked.some((x) => x.url.includes("board.example.com")), sites(a.asked));
  console.log("\nWhat loads from other websites in Advocate, signed in:\n  " + (sites(a.asked).join("\n  ") || "nothing"));
  const s = await visit(browser, null, visits().filter((v) => only.test(v)));
  console.log("\nWhat loads from other websites signed out:\n  " + (sites(s.asked).join("\n  ") || "nothing"));
} finally {
  await browser.close();
  server.close();
  await (await getPglite()).close();
}
console.log(failures ? `\nlockdown outside probe: ${failures} FAILED` : "\nlockdown outside probe: all passed");
process.exit(failures ? 1 : 0);
