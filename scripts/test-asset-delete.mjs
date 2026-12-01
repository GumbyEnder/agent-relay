#!/usr/bin/env node
/**
 * test-asset-delete.mjs — DELETE /api/buzzy/assets/:id removes one file, and
 * only from the account that owns it.
 *
 * Drives a RUNNING server (default http://127.0.0.1:3000) through the
 * magic-link dev-inbox sign-in, uploads a file, and checks:
 *
 *   - DELETE 200 with deleted.asset=1 and the row's byte count
 *   - GET after the delete is 404, and the Library list no longer names it
 *   - a second DELETE is 404 (the row is gone, the route still answers)
 *   - another account's DELETE of that id is 404 and its own file is untouched —
 *     an id that is not yours must be indistinguishable from one that is missing
 *   - signed out is 401 signed_out; a non-numeric id falls through as 404
 *   - re-uploading the same bytes afterwards is a fresh insert, not a duplicate
 *     hit: (user_id, sha256) is freed by the delete
 *
 * The tags/graph-thumbnail counts are asserted to be numbers; nothing in the
 * product writes thumb_asset_id yet (0063 reserved the slot), so the nulling in
 * the route is a safety net that cannot be exercised over HTTP today.
 *
 * Requires the dev mail inbox (.data/outbound-mail.jsonl in the server's cwd),
 * i.e. a server started WITHOUT SMTP/RESEND settings and WITHOUT DATABASE_URL
 * (embedded PGLite) or against a scratch Postgres.
 *
 * Usage: node scripts/test-asset-delete.mjs [baseUrl] [mailLogPath]
 */
import { readFileSync, existsSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:3000";
const MAIL_LOG = process.argv[3] || ".data/outbound-mail.jsonl";

let failures = 0;
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

async function readMailUrl(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === email) {
            const url =
              mail.actionUrl ||
              (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"?/)?.[1] ||
              (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail found for ${email} in ${MAIL_LOG}`);
}

async function signIn(email) {
  const res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}: ${await res.text()}`);
  const url = await readMailUrl(email);
  const vres = await fetch(url, { redirect: "manual" });
  const setCookies = vres.headers.getSetCookie?.() ?? [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) throw new Error(`no session cookie from verify (status ${vres.status})`);
  return cookie;
}

async function upload(cookie, name, type, bytes) {
  const res = await fetch(`${BASE}/api/buzzy/assets`, {
    method: "POST",
    headers: { "content-type": type, "x-bz-path": name, origin: BASE, ...(cookie ? { cookie } : {}) },
    body: bytes,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function del(cookie, id) {
  const res = await fetch(`${BASE}/api/buzzy/assets/${id}`, {
    method: "DELETE",
    headers: { accept: "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function get(cookie, id) {
  const res = await fetch(`${BASE}/api/buzzy/assets/${id}`, {
    headers: { origin: BASE, ...(cookie ? { cookie } : {}) },
  });
  return { status: res.status };
}

async function list(cookie) {
  const res = await fetch(`${BASE}/api/buzzy/assets?limit=300`, {
    headers: { accept: "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, items: (json && json.items) || [] };
}

const run = `del${Date.now().toString(36)}`;
const owner = await signIn(`bz-asset-del-${run}@test.local`);
const other = await signIn(`bz-asset-del-other-${run}@test.local`);
console.log(`base=${BASE} run=${run}`);

const bytes = Buffer.from(`delete me ${run}\n`);
const name = `qa-delete-${run}.txt`;
const up = await upload(owner, name, "text/plain", bytes);
check("upload returns an id", (up.status === 200 || up.status === 201) && up.json?.id, `${up.status} ${JSON.stringify(up.json)}`);
const id = String(up.json?.id ?? "");
check("the file is served before the delete", (await get(owner, id)).status === 200);

// The negative that matters most: another account must not be able to delete it,
// and must not learn that it exists.
const theirs = await del(other, id);
check("another account's DELETE is 404", theirs.status === 404 && theirs.json?.code === "not_found",
  `${theirs.status} ${JSON.stringify(theirs.json)}`);
check("...and the file is still there", (await get(owner, id)).status === 200);

const signedOut = await del(null, id);
check("signed out DELETE is 401 signed_out",
  signedOut.status === 401 && signedOut.json?.code === "signed_out", `${signedOut.status} ${JSON.stringify(signedOut.json)}`);

const strung = await del(owner, `${id}-not-a-number`);
check("a non-numeric id falls through as 404", strung.status === 404, `status ${strung.status}`);

const gone = await del(owner, id);
check("the owner's DELETE is 200", gone.status === 200 && gone.json?.ok === true,
  `${gone.status} ${JSON.stringify(gone.json)}`);
check("it reports one asset removed", gone.json?.deleted?.asset === 1, JSON.stringify(gone.json?.deleted));
check("it reports the bytes reclaimed", gone.json?.bytes === bytes.length,
  `bytes=${gone.json?.bytes} expected=${bytes.length}`);
check("it names the file it removed", gone.json?.filename === name, String(gone.json?.filename));
check("the tag and thumbnail counts are numbers",
  typeof gone.json?.deleted?.tags === "number" && typeof gone.json?.deleted?.thumbnails === "number",
  JSON.stringify(gone.json?.deleted));
check("it says what a delete does not reach", /backups/.test(String(gone.json?.note || "")), String(gone.json?.note));

check("GET after the delete is 404", (await get(owner, id)).status === 404);
const after = await list(owner);
check("the Library list no longer names it", !after.items.some((i) => String(i.filename) === name),
  JSON.stringify(after.items.filter((i) => String(i.filename).includes(run)).map((i) => i.filename)));

const again = await del(owner, id);
check("a second DELETE is 404", again.status === 404 && again.json?.code === "not_found",
  `${again.status} ${JSON.stringify(again.json)}`);

// Content addressing is per (user_id, sha256): the delete frees the row, so the
// same bytes must upload again as a new file rather than a duplicate hit.
const re = await upload(owner, name, "text/plain", bytes);
check("the same bytes upload again as a fresh file",
  (re.status === 200 || re.status === 201) && re.json?.duplicate === false && re.json?.id && String(re.json.id) !== id,
  `${re.status} ${JSON.stringify(re.json)}`);
if (re.json?.id) {
  check("the re-uploaded file is served", (await get(owner, String(re.json.id))).status === 200);
  await del(owner, String(re.json.id));
}

const theirsList = await list(other);
check("the other account's list is empty of our files", !theirsList.items.some((i) => String(i.filename) === name),
  JSON.stringify(theirsList.items.map((i) => i.filename)));

console.log(failures ? `test-asset-delete: ${failures} check(s) failed` : "test-asset-delete: all checks passed");
process.exit(failures ? 1 : 0);
