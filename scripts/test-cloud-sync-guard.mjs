#!/usr/bin/env node
/**
 * Guard: nothing on a computer goes to the cloud unless the person pushes it.
 *
 * Owner, 2026-11-30: "the stuff on your local version does not go to the cloud version by
 * default … They have to deliberately want that change to be pushed to the cloud for that to
 * be done for them." A limit like that is enforced in code (AGENTS.md: "every limit is
 * enforced"), so this fails the build when:
 *
 *   1. anything but the Push route and the press of Yes (acceptOffer) calls pushUnits;
 *   2. pushUnits stops checking for `confirm: true` before anything else;
 *   3. any code but pushUnits on the computer talks to the cloud's two up-going doors
 *      (POST /api/buzzy/sync/push, PUT /api/buzzy/sync/file) — the background puller only reads;
 *   4. the Cloud page sends `confirm: true` other than right after the person's Yes;
 *   5. a conversation can push without the person's own press (cloudChoice from the request);
 *   6. BeeZilla (and every Zilla agent, which shares the persona) stops being told where
 *      things live, or the Cloud page stops reading its sentences from the server;
 *   7. Lockdown stops being asked: by pushUnits after the yes, before each file and each batch of
 *      a push already running, and first of all by the website's two doors.
 *
 * Run: node scripts/test-cloud-sync-guard.mjs
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
let failures = 0;
const check = (ok, label) => {
  if (ok) console.log(`  ok   ${label}`);
  else { failures++; console.error(`  FAIL ${label}`); }
};
const read = (p) => readFileSync(join(ROOT, p), "utf8");

function walk(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    const s = statSync(join(ROOT, p));
    if (s.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|cjs|html)$/.test(name)) out.push(p);
  }
  return out;
}
const files = [...walk("src"), ...walk("public")];

/** A match inside a comment (a line of JSDoc, or after //) is words about the code, not code. */
function inComment(text, index) {
  const lineStart = text.lastIndexOf("\n", index) + 1;
  const before = text.slice(lineStart, index);
  return /^\s*(\*|\/\*|\/\/)/.test(before) || before.includes("//");
}

/** The body of `export async function <name>(` up to the next top-level export or section rule. */
function bodyOf(text, name) {
  const start = text.indexOf(`export async function ${name}(`);
  if (start < 0) return "";
  const rest = text.slice(start + 1);
  const end = rest.search(/\n(export |\/\/ ── )/);
  return text.slice(start, end < 0 ? undefined : start + 1 + end);
}

console.log("\nNothing on a computer goes up unless the person pushes it\n");

// 1. Who calls pushUnits.
const callers = [];
for (const f of files) {
  const text = readFileSync(join(ROOT, f), "utf8");
  for (const m of text.matchAll(/\bpushUnits\s*\(/g)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (/export async function\s*$/.test(before)) continue; // the definition itself
    if (inComment(text, m.index)) continue;
    callers.push(relative(ROOT, join(ROOT, f)));
  }
}
const local = read("src/lib/buzzy/cloudSyncLocal.ts");
const nitro = read("src/lib/buzzy/cloudSync.nitro.ts");
check(
  callers.sort().join(",") === ["src/lib/buzzy/cloudSync.nitro.ts", "src/lib/buzzy/cloudSyncLocal.ts"].join(","),
  `pushUnits is called only by the Push route and acceptOffer (found: ${callers.join(", ") || "none"})`,
);
check([...local.matchAll(/\bpushUnits\s*\(/g)].filter((m) => !inComment(local, m.index)).length === 2, "cloudSyncLocal.ts: the definition and one call (acceptOffer)");
check(/export async function acceptOffer[\s\S]*?const r = await pushUnits\(sql, userId, \{ manifest: offer\.manifest \}, \{ confirm: true \}, deps\);/.test(local),
  "acceptOffer pushes exactly the frozen manifest its own question showed");
check(/const frozen = await collect\(sql, userId, chosen\.map/.test(local) && /const items = \{ scope: \{ sessionId: o\.sessionId, everything: o\.everything \}, manifest \};/.test(local)
  && /const what = describe\(manifest, /.test(local),
  "the question freezes what it shows when it is asked, and is written from that frozen copy");
check(/createHash\("sha256"\)\.update\(bytes\)\.digest\("hex"\) !== f\.sha256/.test(local),
  "a file goes only if its bytes are still the ones that were chosen");
check(/UPDATE buzzy_sync_offers SET used_at = now\(\)\s*WHERE id = \$\{offerId\} AND user_id = \$\{userId\} AND used_at IS NULL/.test(local),
  "an offer is claimed once, by its own person, before anything is pushed");
check((nitro.match(/\bpushUnits\s*\(/g) ?? []).length === 1 && /which === "push" && method === "POST"[\s\S]{0,400}pushUnits\(sql, user\.id, b\.items, \{ confirm: b\.confirm/.test(nitro),
  "the Push route hands the page's own confirm to pushUnits, nothing else");

// 2. The first thing pushUnits does is ask for the yes; its work (pushAfterYes) is private to it.
const push = bodyOf(local, "pushUnits");
check(push.length > 0, "pushUnits exists");
const firstIf = push.slice(push.indexOf("{", push.indexOf(")")) + 1).trim();
check(firstIf.startsWith("if (o.confirm !== true)"), "pushUnits refuses before anything else unless confirm is exactly true");
check(/\n {2}return oneAtATime\(userId, \(\) => pushAfterYes\(sql, userId, what, o\.force === true, deps\)\);\n\}/.test(push),
  "after the yes, pushUnits hands the work to pushAfterYes, one at a time per person");
const afterYes = [...local.matchAll(/\bpushAfterYes\s*\(/g)].filter((m) => !inComment(local, m.index));
check(afterYes.length === 2 && !/export\s+async\s+function\s+pushAfterYes/.test(local), "pushAfterYes is not exported and is called only by pushUnits");
for (const f of files) {
  if (f.endsWith("cloudSyncLocal.ts")) continue;
  if (/\bpushAfterYes\b/.test(readFileSync(join(ROOT, f), "utf8"))) check(false, `${f} names pushAfterYes`);
}

// 3. Only pushUnits uses the cloud's doors that take things up.
const pushDoor = /"\/api\/buzzy\/sync\/push"/g;
const fileDoor = /"\/api\/buzzy\/sync\/file",\s*\{\s*method: "PUT"/g;
check((local.match(pushDoor) ?? []).length === 1 && (push.match(pushDoor) ?? []).length === 1, "POST /api/buzzy/sync/push is called from pushUnits only");
check((local.match(fileDoor) ?? []).length === 1 && (push.match(fileDoor) ?? []).length === 1, "PUT /api/buzzy/sync/file is called from pushUnits only");
const pull = bodyOf(local, "pullNow") + bodyOf(local, "pullRound") + local.slice(local.indexOf("export function ensureCloudPuller"));
check(!/sync\/push|method: "PUT"|pushUnits|acceptOffer/.test(pull), "the background puller only reads");
for (const f of files) {
  if (f.endsWith("cloudSyncLocal.ts") || f.endsWith("cloudSync.nitro.ts") || f.endsWith("cloudSyncCloud.ts")) continue;
  const text = readFileSync(join(ROOT, f), "utf8");
  if (/\/api\/buzzy\/sync\/push|\/api\/buzzy\/sync\/file["'`]/.test(text) && !f.endsWith("cloud.html")) {
    check(false, `${f} names a door that takes things up to the cloud`);
  }
}

// 4. The Cloud page sends the yes only right after the person's Yes.
const page = read("public/buzzy/cloud.html");
const yeses = [...page.matchAll(/confirm: true/g)].filter((m) => !inComment(page, m.index));
check(yeses.length === 4, `the Cloud page sends confirm: true in four places (push, unlink here, link yes, unlink a computer) — found ${yeses.length}`);
for (const m of yeses) {
  const before = page.slice(Math.max(0, m.index - 420), m.index);
  check(/\.then\(function \(yes\) \{\s*if \(!yes\) return;/.test(before), `confirm: true at ${m.index} follows the person's Yes in the question`);
}
check(!/addEventListener\("click", function \(e\) \{[^}]*ask-back/.test(page) && !/ask-back[^\n]*onclick/.test(page),
  "the question never closes on a click beside it (only its X, Esc or an answer)");

// 5. A conversation pushes only on the person's own press.
const chat = read("src/lib/buzzy/chat.nitro.ts");
const server = read("src/lib/buzzy/server.ts");
check(/const cloudChoice: string \| null =\s*typeof body\.choice === "string" && \/\^cloud-push\(\?::off_\[a-f0-9\]\{24\}\|-no\)\$\/\.test\(body\.choice\) \? body\.choice : null;/.test(chat),
  "the chat takes cloudChoice only from the request's own choice (a button press)");
check((server.match(/acceptOffer\(/g) ?? []).length === 1 && /else if \(cloudPress\) \{[^}]*const done = await acceptOffer\(sql, userId, cloudPress\);/.test(server),
  "a conversation pushes only when the request carries the press of Yes for an offer");
check(/const cloudPress = offerIdOfChoice\(req\.cloudChoice\);/.test(server), "the offer pressed comes from the request, not from the model");
check(!/pushUnits/.test(server), "the conversation never calls pushUnits itself");

// 6. Every agent is told where things live; the page says the server's sentences.
check(/const systemPrompt =\s*persona \+ whereThingsLiveNote\(isLocalRuntime\(\)\) \+/.test(server) &&
  (server.match(/\{ role: "system", content: systemPrompt \}/g) ?? []).length === 1,
  "every turn's system prompt carries where things live right after the persona (shared by every Zilla agent)");
check(/words\.staysHere/.test(page) && /words\.comesDown/.test(page) && /words\.question/.test(page) && /words\.yes/.test(page),
  "the Cloud page says the server's own sentences for the rule and the question");
const nav = read("public/buzzy/nav.js");
check(/href="\/buzzy\/cloud"/.test(nav), "the settings gear leads to the Cloud page");

// 7. In Lockdown nothing goes up, and the website takes nothing.
const cloudSide = read("src/lib/buzzy/cloudSyncCloud.ts");
const own = push.slice(0, push.indexOf("\n}"));
check(/if \(await lockdownNow\(sql, userId\)\) return refuse\(403, LOCKDOWN_CODE, PUSH_OFF\);\n {2}return oneAtATime\(/.test(own),
  "pushUnits asks for Lockdown after the yes, right before the work starts");
const work = push.slice(push.indexOf("async function pushAfterYes"));
check(/for \(const f of files\) \{[^{}]*if \(await lockdownNow\(sql, userId\)\) \{ locked = PUSH_OFF; break; \}[\s\S]*"\/api\/buzzy\/sync\/file"/.test(work),
  "a running push asks again before each file");
check(/from \+= PUSH_BATCH\) \{\s*if \(await lockdownNow\(sql, userId\)\) \{ locked = PUSH_OFF; break; \}[\s\S]*"\/api\/buzzy\/sync\/push"/.test(work),
  "a running push asks again before each batch");
for (const door of ["receiveFile", "receiveRows"]) {
  check(/\{\n {2}if \(await lockdownNow\(sql, device\.userId\)\) return refuse\(403, LOCKDOWN_CODE, PUSH_OFF_THERE\);/.test(bodyOf(cloudSide, door)),
    `the website's ${door} refuses first of all in Lockdown`);
}

console.log(failures ? `\ncloud-sync guard: ${failures} check(s) failed` : "\ncloud-sync guard: all checks passed");
process.exit(failures ? 1 : 0);
