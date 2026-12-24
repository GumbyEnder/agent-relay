// npx tsx scripts/test-sweep-getting-started-in-the-app.ts
// The app on a computer signs every request with a header and has no cookie (desktop/main.mjs). Its
// first open starts with getting started all the same, where BZ_SETUP_FIRST_VISIT=1. The real page handler.
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BETTER_AUTH_SECRET;
delete process.env.AUTH_SECRET;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_SETUP_FIRST_VISIT = "1";
const { getSql } = await import("../src/lib/db");
const pages = (await import("../src/lib/buzzy/pages.nitro")).default;
const sql = await getSql();
const site = new H3().all("/**", pages);
const person = async (id: string) => {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Someone', ${`${id}@example.test`}, true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
};
const open = async (id: string, path = "/buzzy/talk", extra: Record<string, string> = {}) => {
  const res = await site.fetch(new Request(`http://127.0.0.1:7331${path}`, { headers: { host: "127.0.0.1:7331", ...(id ? { authorization: `Bearer ${id}-token` } : {}), ...extra } }));
  await res.arrayBuffer();
  return [res.status, res.headers.get("location")].filter(Boolean).join(" ");
};
let checks = 0;
const ok = async (name: string, fn: () => Promise<void>) => { await fn(); checks++; console.log("ok", name); };
await person("new");
// The app has one owner, known by the token of this start (src/lib/local-owner.ts). Nobody else is let in.
process.env.BZ_LOCAL_TOKEN = "owner-token";
const seen = (step: string, done: boolean) => sql`
  INSERT INTO buzzy_getting_started (user_id, step, done_at) VALUES ('local_owner', ${step}, ${done ? new Date().toISOString() : null})`;
const forget = () => sql`DELETE FROM buzzy_getting_started WHERE user_id = 'local_owner'`;

await ok("the app: the first open starts with getting started, and only that one", async () => {
  process.env.BZ_RUNTIME = "local";
  assert.equal(await open("owner"), "302 /buzzy/getting-started");
  assert.equal(await open("owner", "/buzzy/talk", { "x-bz-shell": "1" }), "200", "never the page shell's own fetch");
  assert.equal(await open("owner", "/buzzy/talk?job=j1"), "200", "a visit that asks for something gets it");
  await seen("hive", true);
  assert.equal(await open("owner"), "200", "they finished it");
  await forget();
  assert.equal(await open("nobody"), "200", "a header that is nobody's");
  assert.equal(await open("new"), "200", "nor is somebody with a session from elsewhere the owner");
  await seen("welcome", false);
  assert.equal(await open("owner"), "200", "seen once is enough");
  await forget();
});
await ok("the website: a header alone is a program, and is never sent anywhere", async () => {
  process.env.BZ_RUNTIME = "cloud";
  assert.equal(await open("new"), "200");
});
console.log(`${checks} checks passed`);
process.exit(0);   // the app's page starts the cloud puller, which would keep this running
