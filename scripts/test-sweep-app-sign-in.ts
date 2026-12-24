// npx tsx scripts/test-sweep-app-sign-in.ts
// Inside the app nobody is asked to sign in: the window's per-launch token (desktop/main.mjs adds it
// to every request, streams and downloads included) is the person, on every address the pages use.
// Without the token, or under another host name, the same addresses answer nobody. The addresses are
// read from the pages and the handlers from vite.config.ts, so a new one is covered by itself.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { H3 } from "h3";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "bz-app-sign-in-"));
Object.assign(process.env, { BZ_RUNTIME: "local", BZ_DATA_DIR: dir, BZ_LOCAL_TOKEN: "window-token", DATABASE_URL: "", VITE_AUTH_ENABLED: "true" });
for (const k of ["BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_MANAGED_EXPIRED"]) delete process.env[k];
const called: string[] = [];
globalThis.fetch = (async (u: RequestInfo | URL) => { called.push(String(u)); throw new Error("nothing may be called here"); }) as typeof fetch;

// Who is asking is decided in one place. A handler that reads the website's session itself would
// say "sign in" inside the app.
const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const asksItself = walk(join(root, "src")).filter((f) => /\.tsx?$/.test(f) && !/[\\/]lib[\\/]auth[\\/]/.test(f) && /\bauth\.api\.getSession\b/.test(readFileSync(f, "utf8")));
assert.deepEqual(asksItself, [], "use getSessionUserFromHeaders or getSessionUser");

const vite = readFileSync(join(root, "vite.config.ts"), "utf8");
const app = new H3();
const mounted = [...vite.matchAll(/route: "(\/api\/[^"]+)",\s*handler: "\.\/(src\/[^"]+)"/g)].filter((m) => !m[2]!.includes("/private/"));
assert.ok(mounted.length > 40);
const { getSql, getPglite } = await import("../src/lib/db");
await getSql();
for (const [, route, file] of mounted) app.all(route!, (await import(pathToFileURL(join(root, file!)).href)).default);

const pages = join(root, "public/buzzy");
const used = new Set<string>();
for (const f of readdirSync(pages).filter((n) => /\.(js|html)$/.test(n))) {
  for (const m of readFileSync(join(pages, f), "utf8").matchAll(/["'`](\/api\/(?:buzzy|wallet|recipes\/local)[a-z0-9/-]*)(?=[?"'`])/g)) used.add(m[1]!.replace(/\/$/, ""));
}
for (const more of ["/api/auth/get-session", "/api/recipes/local"]) used.add(more);

const ask = async (path: string, headers: Record<string, string>) => {
  const stop = new AbortController();
  const r = await app.fetch(new Request(`http://127.0.0.1:7331${path}`, { headers, signal: stop.signal }));
  const text = await Promise.race([r.text().catch(() => ""), new Promise<string>((done) => setTimeout(() => done(""), 1500))]);
  stop.abort();
  return { status: r.status, text };
};
const refused = (a: { status: number; text: string }) => a.status === 401 || /"code":"(signed_out|unauthorized|unauthenticated)"/.test(a.text);
const inside = { host: "127.0.0.1:7331", authorization: "Bearer window-token" };
let gated = 0;
const asked: string[] = [];
for (const path of [...used].sort()) {
  if (refused(await ask(path, inside))) asked.push(path);
  if (!refused(await ask(path, { host: "127.0.0.1:7331" }))) continue;
  gated++;
  assert.ok(refused(await ask(path, { ...inside, host: "evil.example" })), `${path} answers only this computer's own name`);
  assert.ok(refused(await ask(path, { ...inside, authorization: "Bearer window-tokem" })), `${path} wants this launch's token`);
}
assert.deepEqual(asked, [], "these would ask the person to sign in, inside the app");
// The Download page asks GitHub which version is newest; nothing about the person goes along.
assert.deepEqual(called.filter((u) => !u.startsWith("https://github.com/GumbyEnder/agent-relay/releases/download/")), [], "with no AI and no account, looking at every page calls nobody");
assert.ok(gated >= 30, `only ${gated} of ${used.size} addresses are for the person alone`);
assert.equal(JSON.parse((await ask("/api/auth/get-session", inside)).text).user.id, "local_owner");
assert.equal((await ask("/api/auth/get-session", { host: "127.0.0.1:7331" })).text, "null");
console.log(`PASS: ${used.size} addresses the pages use answer the app's window, ${gated} of them nobody else`);
await (await getPglite()).close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
