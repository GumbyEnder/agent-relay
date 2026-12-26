// npx tsx scripts/test-sweep-page-analytics-http.ts
// The page-view tag on the pages the server really sends: a real sign-in, a real saved mode
// (in-process PGlite), the real page handler. The rules by themselves: test-sweep-no-outside-trackers.ts.
import assert from "node:assert/strict";
import { H3 } from "h3";
import { BEEZILLA_CLIENT_ID } from "../src/lib/analytics-id";
import { handleAuthRequest } from "../src/lib/auth/server";
import { getSessionUserFromHeaders } from "../src/lib/auth/verify.server";
import { getSql } from "../src/lib/db";
import { latestDevMailFor } from "../src/lib/mailer";
import { setMode } from "../src/lib/buzzy/openBoards";
import pages from "../src/lib/buzzy/pages.nitro";

const ORIGIN = "http://127.0.0.1:8090";
const app = new H3();
app.all("/**", pages);

/** How many page-view tags (loader, snippet) the page carries. */
async function tags(path: string, cookie?: string, host = "127.0.0.1:8090") {
  const headers: Record<string, string> = { host };
  if (cookie) headers.cookie = cookie;
  const res = await app.fetch(new Request(ORIGIN + path, { headers }));
  assert.equal(res.status, 200, `${path} is served, got ${res.status}`);
  const body = await res.text();
  assert.ok(body.includes("/buzzy/nav.js"), `${path} is the whole page`);
  return { loader: body.split("openpanel.dev/op1.js").length - 1, snippet: body.split("window.op('init'").length - 1, body };
}
const count = async (path: string, cookie?: string) => { const { loader, snippet } = await tags(path, cookie); return [loader, snippet]; };
const PAGES = ["/buzzy/talk", "/buzzy/memory", "/buzzy/sketch", "/buzzy/library"];
const ONE = [1, 1];
const NONE = [0, 0];

// ── signed out: as before ──
for (const path of [...PAGES, "/buzzy/landing"]) assert.deepEqual(await count(path), ONE, `${path} signed out`);
assert.deepEqual(await count("/buzzy/talk", "theme=dark"), ONE, "a cookie that is no session is still signed out");
assert.ok((await tags("/buzzy/talk", undefined, "app.beezilla.net")).body.includes(BEEZILLA_CLIENT_ID), "the website still counts into its own project");
assert.deepEqual(await count("/buzzy/device"), NONE, "the device approval page never carries it");
console.log("✓ signed out: every page carries the tag once, as before");

// ── a real session ──
const email = `page-tag-${Date.now()}@example.com`;
const sent = await handleAuthRequest(new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN, accept: "application/json" },
  body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
}));
assert.ok(sent.ok, `magic link send: ${sent.status}`);
const verify = await handleAuthRequest(new Request(latestDevMailFor(email)!.actionUrl!, { headers: { accept: "text/html" } }));
const cookie = verify.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => /session_token=./.test(c)).join("; ");
assert.ok(cookie, `the link signs in (status ${verify.status})`);
// Asked once here, so loading the account code does not count against the page's short wait.
const user = await getSessionUserFromHeaders(new Headers({ cookie }));
assert.ok(user, "the session belongs to an account");
const sql = await getSql();
const choose = async (mode: string) => {
  const r = await setMode(sql, user!.id, { mode, confirm: true }, {});
  assert.equal(r.status, 200, `${mode} saved`);
};

for (const path of PAGES) assert.deepEqual(await count(path, cookie), ONE, `${path}: signed in, no mode chosen yet (Advocate)`);
await choose("open");
for (const path of PAGES) assert.deepEqual(await count(path, cookie), ONE, `${path}: Open`);
await choose("lockdown");
for (const path of PAGES) assert.deepEqual(await count(path, cookie), NONE, `${path}: Lockdown`);
for (const path of PAGES) assert.ok(!(await tags(path, cookie)).body.includes("openpanel"), `${path}: nothing of it is left in Lockdown`);
await choose("advocate");
for (const path of PAGES) assert.deepEqual(await count(path, cookie), ONE, `${path}: back in Advocate`);
console.log("✓ signed in: the tag in Advocate and Open, none in Lockdown, back again after");

assert.deepEqual(await count("/buzzy/talk", "agent-relay.session_token=not-a-session.sig"), NONE, "a session nobody could confirm is not counted");

// ── the app on a computer ── (the cloud puller asked its one question at the first page above)
process.env.BZ_RUNTIME = "local";
for (const path of PAGES) {
  assert.deepEqual(await count(path), NONE, `${path}: the app, signed out`);
  assert.deepEqual(await count(path, cookie), NONE, `${path}: the app, signed in`);
}
delete process.env.BZ_RUNTIME;
console.log("✓ the app on a computer: never");
process.exit(0);
