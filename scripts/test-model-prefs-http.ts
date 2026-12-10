/**
 * The seven model controls must be settable by the person they belong to.
 *
 * #124–#130 promised a user control for each of: best value, best quality,
 * fastest, lowest cost, private/local only, preferred provider, and a monthly
 * spend cap. All seven existed in the server policy (`modelPolicy` +
 * `readModelPrefs`, read on every turn) and in the console's agent-key route
 * `/api/agent/me/prefs` — but nothing on beezilla.net wrote them, so a person
 * could not set a single one. The machinery was live and unkeepable at once.
 *
 * This drives the real handler with a real session: signs in through the real
 * auth path (magic link + dev inbox), then proves
 *   · signed out is refused (the row is per account, not per deployment),
 *   · every control round-trips and is answered with the read-back,
 *   · an invalid value is refused AND leaves the stored value alone,
 *   · a patch merges: another key already in the row survives (the same row
 *     carries console settings this product does not own),
 *   · clearing a control returns it to its default rather than storing a lie.
 *
 * Hermetic: in-memory PGlite, every migration, no network, no model calls.
 * Run: `npx tsx scripts/test-model-prefs-http.ts` (wired into `test:ci`).
 */
import assert from "node:assert/strict";
import { H3 } from "h3";
import chat from "../src/lib/buzzy/chat.nitro";
import pages from "../src/lib/buzzy/pages.nitro";
import { handleAuthRequest } from "../src/lib/auth/server";
import { latestDevMailFor } from "../src/lib/mailer";
import { getSql } from "../src/lib/db";

const ORIGIN = "http://127.0.0.1:8090";
const app = new H3();
app.all("/**", chat);
// Pages are a separate handler in production; mount it too so the panel check
// asks the real page handler rather than the API handler.
const pageApp = new H3();
pageApp.all("/**", pages);

let passed = 0;
function check(ok: boolean, what: string) {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
}

async function call(
  path: string,
  opts: { cookie?: string; method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = { host: "127.0.0.1:8090", origin: ORIGIN };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await app.fetch(
    new Request(ORIGIN + path, {
      method: opts.method ?? "GET",
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

// ── a real session ────────────────────────────────────────────────────────
const email = `model-prefs-${Date.now()}@example.com`;
const send = await handleAuthRequest(
  new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, accept: "application/json" },
    body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
  }),
);
assert.ok(send.ok, `magic link send: ${send.status}`);
const link = latestDevMailFor(email)?.actionUrl;
assert.ok(link, "magic link captured in the dev inbox");
const verify = await handleAuthRequest(new Request(link!, { headers: { accept: "text/html" } }));
const cookie = verify.headers
  .getSetCookie()
  .map((c) => c.split(";")[0])
  .filter((c) => /session_token=./.test(c) || /session_data=./.test(c))
  .join("; ");
assert.ok(/session_token=/.test(cookie), `the link signs in (status ${verify.status})`);
console.log("✓ signed in through the real auth handler");

const session = await handleAuthRequest(
  new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie, accept: "application/json" } }),
);
const userId = (await session.json())?.user?.id;
assert.ok(userId, "the session names the account");
const sql = await getSql();

// ── signed out is refused ─────────────────────────────────────────────────
const anon = await call("/api/buzzy/model-prefs");
check(anon.status === 401 && anon.json?.code === "signed_out", "signed out → 401 signed_out");
const anonWrite = await call("/api/buzzy/model-prefs", {
  method: "PATCH",
  body: { prefs: { modelPreference: "cheapest" } },
});
check(anonWrite.status === 401, "signed out cannot write a preference");

// ── the defaults, read back ───────────────────────────────────────────────
const first = await call("/api/buzzy/model-prefs", { cookie });
check(first.status === 200 && first.json?.ok === true, "GET → 200 ok");
check(first.json.prefs.preference === "value", "before any save the answer is Best value");
check(first.json.prefs.preferenceSource === "default", "and it says so: preferenceSource=default");
check(first.json.prefs.localOnly === false, "private/local-only starts off");
check(first.json.prefs.budgetCapCents === undefined, "no cap until one is set");
check(typeof first.json.policyVersion === "string" && first.json.policyVersion.length > 0, "the policy version is reported");
const controls: any[] = first.json.controls ?? [];
check(controls.length === 4, `four controls: answer style, private, provider, cap (got ${controls.length})`);
const prefControl = controls.find((c) => c.key === "modelPreference");
check(
  prefControl && prefControl.options.map((o: any) => o.value).join(",") === "value,thorough,faster,cheapest",
  "the four answer styles are exactly what the policy understands",
);
check(
  controls.every((c: any) => typeof c.label === "string" && c.label.length > 0),
  "every control is labelled for a person, not by its key",
);

// ── another key in the same row must survive a model patch ────────────────
// The prefs row is shared with the console; a blind write would delete it.
await sql`
  insert into ar_operator_prefs (user_id, prefs)
  values (${userId}, ${JSON.stringify({ theme: "dark", consoleNote: "keep me" })}::jsonb)
  on conflict (user_id) do update set prefs = ${JSON.stringify({ theme: "dark", consoleNote: "keep me" })}::jsonb
`;

const thorough = await call("/api/buzzy/model-prefs", {
  cookie,
  method: "PATCH",
  body: { prefs: { modelPreference: "thorough" } },
});
check(thorough.status === 200, "PATCH best quality → 200");
check(thorough.json?.prefs?.preference === "thorough", "the read-back is thorough, not the patch echoed");
check(thorough.json.prefs.preferenceSource === "stored", "and it is marked stored");

const rows = (await sql`
  select prefs from ar_operator_prefs where user_id = ${userId} limit 1
`) as Array<{ prefs: Record<string, unknown> }>;
check(rows[0]?.prefs?.theme === "dark", "a key the console owns survives the model patch");
check(rows[0]?.prefs?.consoleNote === "keep me", "…and so does the next one (merge, not replace)");
check(rows[0]?.prefs?.modelPreference === "thorough", "the model preference is on that same row");

// ── the other controls ────────────────────────────────────────────────────
const others = await call("/api/buzzy/model-prefs", {
  cookie,
  method: "PATCH",
  body: { prefs: { localOnly: true, budgetCapCents: 2500, provider: "nous" } },
});
check(others.status === 200, "PATCH private + cap + provider → 200");
check(others.json.prefs.localOnly === true, "private/local-only is on");
check(others.json.prefs.budgetCapCents === 2500, "the cap is stored in cents ($25.00)");
check(others.json.prefs.provider === "nous", "the preferred provider is stored");
check(others.json.prefs.preference === "thorough", "an unrelated control keeps its saved value");

const again = await call("/api/buzzy/model-prefs", { cookie });
check(again.json.prefs.preference === "thorough", "a later GET still reads thorough");
check(again.json.prefs.localOnly === true && again.json.prefs.budgetCapCents === 2500, "…and the other two");

// ── what must be refused, and that a refusal changes nothing ──────────────
const badPref = await call("/api/buzzy/model-prefs", {
  cookie,
  method: "PATCH",
  body: { prefs: { modelPreference: "turbo" } },
});
check(badPref.status === 400 && badPref.json?.code === "invalid_preference", "an unknown answer style is a 400");
check(/value,thorough,faster,cheapest|value, faster, thorough, cheapest/.test(badPref.json?.error ?? ""), "the refusal names the values it accepts");

const badBool = await call("/api/buzzy/model-prefs", { cookie, method: "PATCH", body: { prefs: { localOnly: "yes" } } });
check(badBool.status === 400, "a non-boolean private flag is a 400");

const badCap = await call("/api/buzzy/model-prefs", { cookie, method: "PATCH", body: { prefs: { budgetCapCents: -5 } } });
check(badCap.status === 400, "a negative cap is a 400");

const floatCap = await call("/api/buzzy/model-prefs", { cookie, method: "PATCH", body: { prefs: { budgetCapCents: 12.5 } } });
check(floatCap.status === 400, "a fractional cent is a 400");

const empty = await call("/api/buzzy/model-prefs", { cookie, method: "PATCH", body: { prefs: {} } });
check(empty.status === 400, "an empty patch is refused rather than reported as saved");

const strayKey = await call("/api/buzzy/model-prefs", { cookie, method: "PATCH", body: { prefs: { theme: "light" } } });
check(strayKey.status === 400, "a key this route does not own is refused (theme belongs to the console)");

const afterRefusals = await call("/api/buzzy/model-prefs", { cookie });
check(afterRefusals.json.prefs.preference === "thorough", "after four refusals the saved style is untouched");
check(afterRefusals.json.prefs.budgetCapCents === 2500, "…and so is the cap");
const rowAfter = (await sql`
  select prefs from ar_operator_prefs where user_id = ${userId} limit 1
`) as Array<{ prefs: Record<string, unknown> }>;
check(rowAfter[0]?.prefs?.theme === "dark", "a refused write did not touch the row");

// ── clearing returns to the default, and says so ──────────────────────────
const cleared = await call("/api/buzzy/model-prefs", {
  cookie,
  method: "PATCH",
  body: { prefs: { modelPreference: null, localOnly: false, provider: null, budgetCapCents: null } },
});
check(cleared.status === 200, "clearing every control → 200");
check(cleared.json.prefs.preference === "value", "the answer style is back to Best value");
check(cleared.json.prefs.preferenceSource === "default", "and reported as the default, not as a saved 'value'");
check(cleared.json.prefs.localOnly === false, "private/local-only is off again");
check(cleared.json.prefs.budgetCapCents === undefined, "the cap is gone, not stored as 0");
check(cleared.json.prefs.provider === undefined, "the provider is gone");
const rowCleared = (await sql`
  select prefs from ar_operator_prefs where user_id = ${userId} limit 1
`) as Array<{ prefs: Record<string, unknown> }>;
check(!("budgetCapCents" in (rowCleared[0]?.prefs ?? {})), "a cleared cap is deleted from the row, not written as null");
check(rowCleared[0]?.prefs?.theme === "dark", "clearing model controls still leaves the console's key alone");

// ── the page must carry the panel that talks to this route ────────────────
const pageRes = await pageApp.fetch(
  new Request(ORIGIN + "/buzzy/profile", { headers: { host: "127.0.0.1:8090", cookie } }),
);
const page = { status: pageRes.status, text: await pageRes.text() };
check(page.status === 200, "/buzzy/profile is served to a signed-in person");
check(page.text.includes("/api/buzzy/model-prefs"), "the page reads and writes the model-prefs route");
check(page.text.includes("How BeeZilla answers"), "the card is titled in the product's words");
check(page.text.includes("id='saveModel'"), "there is a save control");
check(page.text.includes("id='resetModel'"), "there is a way back to the defaults");
// The read-back field is `preference`; `modelPreference` is only the write key.
// Comparing the saved value to the write key marked nothing as chosen — the first
// walk of this page showed four radios and not one of them ticked.
check(page.text.includes("p.preference === o.value"), "the panel marks the saved style from the read-back field");
check(!/p\.modelPreference ===/.test(page.text), "…and never compares against the write-only key");

console.log(`\nALL ${passed} MODEL-PREF CHECKS PASSED`);
