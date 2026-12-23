#!/usr/bin/env node
/**
 * test-buzzy-team.mjs — BZ-F041 E2E: multi-user identity and scoped access.
 *
 * Asserts the things F034 depends on:
 *  1. Owner invites a teammate → invitation record + one-time link, and the
 *     response says plainly that no email was sent.
 *  2. Accepting with the WRONG signed-in account is refused (403 wrong_account).
 *  3. Accepting with the invited account binds it and activates membership.
 *  4. A second use of the same invitation is refused (single-use).
 *  5. Explicitly choosing the team resolves to the OWNER's account and sees the owner's
 *     work — with their own sign-in, no shared credentials.
 *  6. Role enforcement in code: a plain member cannot accept a document,
 *     cannot invite, cannot revoke; an admin can accept but cannot delete.
 *  7. Revoking removes access: scope falls back to the member's own empty account.
 *  8. Ownership negatives: a stranger cannot accept or manage the owner's team.
 *
 * Usage: node scripts/test-buzzy-team.mjs [baseUrl] [mailLogPath]
 */
import { readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";

const BASE = process.argv[2] || "http://127.0.0.1:8090";
const MAIL_LOG = process.argv[3] || ".data/outbound-mail.jsonl";
const STUB_PORT = Number(process.env.BZ_TEAM_STUB_PORT || 4111);

// Minimal deterministic LLM so chat turns materialize a real document. Without
// it the suite silently produces no draft and every decision check 404s.
const stub = createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("chat/completions")) {
    res.writeHead(404).end("{}");
    return;
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let content = "DRAFT: supplier comparison prepared for review.";
    try {
      const body = JSON.parse(raw);
      const sys = String(body.messages?.[0]?.content ?? "");
      // The extraction turn asks for JSON slots; answering with all four lets
      // the NEXT turn satisfy the "all filled" rule and produce a draft.
      if (/json|extract|statement|slot/i.test(sys)) {
        content = JSON.stringify({
          challenge: "compare supplier quotes",
          difficulties: "none identified",
          who_is_involved: "me and my teammate",
          end_goal: "a comparison we can both sign off",
        });
      }
    } catch { /* canned reply is fine */ }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "stub", object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  });
});
await new Promise((r) => stub.listen(STUB_PORT, "127.0.0.1", r));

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
            const url = mail.actionUrl ||
              (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1] ||
              (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail found for ${email}`);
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
  const cookie = (vres.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) throw new Error("no session cookie from verify");
  return cookie;
}

async function api(cookie, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* non-json */ }
  return { status: res.status, json, setCookies: res.headers.getSetCookie().map(c => c.split(";")[0]) };
}

// Follow the real account-selection endpoint and its Set-Cookie, just as a
// browser does. Never rewrite a tested URL or inject an owner parameter.
async function selectAccount(cookie, owner) {
  const selected = await api(cookie, "POST", "/api/buzzy/team/account", { owner });
  if (selected.status !== 200) throw new Error(JSON.stringify(selected));
  const jar = new Map(cookie.split("; ").map(c => { const i = c.indexOf("="); return [c.slice(0, i), c.slice(i + 1)]; }));
  for (const c of selected.setCookies) { const i = c.indexOf("="); jar.set(c.slice(0, i), c.slice(i + 1)); }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

const run = `tm${Date.now().toString(36)}`;
const ownerEmail = `bz-team-owner-${run}@test.local`;
const memberEmail = `bz-team-member-${run}@test.local`;
const adminEmail = `bz-team-admin-${run}@test.local`;
const strangerEmail = `bz-team-stranger-${run}@test.local`;

console.log(`base=${BASE} run=${run}`);

const owner = await signIn(ownerEmail);
let member = await signIn(memberEmail);
let admin = await signIn(adminEmail);
const stranger = await signIn(strangerEmail);
const ownerAccountId = (await api(owner, "GET", "/api/buzzy/team/scope")).json.acting.accountId;

// Owner does some work that a teammate must be able to see.
let r = await api(owner, "POST", "/api/buzzy/recipes/quote-comparison/start", {});
const ownerJob = r.json?.job?.id;
check("setup: owner has work to share", r.status === 201 && typeof ownerJob === "string", `status ${r.status}`);

// 1. invite
r = await api(owner, "POST", "/api/buzzy/team/invite", { email: memberEmail, role: "member" });
const inviteUrl = r.json?.inviteUrl ?? "";
const memberId = r.json?.member?.id;
const token = inviteUrl.split("token=")[1] ?? "";
check(
  "BZ-F041 owner invites a teammate and gets a one-time link",
  r.status === 201 && r.json?.member?.role === "member" && r.json?.member?.status === "invited" && token.length > 8,
  JSON.stringify(r.json).slice(0, 250),
);
check(
  "BZ-F041 invite says plainly that NO email was sent",
  /no email was sent/i.test(r.json?.note ?? ""),
  r.json?.note,
);
check(
  "BZ-F041 inviting your own address is refused",
  (await api(owner, "POST", "/api/buzzy/team/invite", { email: ownerEmail })).status === 400,
);

// 2. wrong account cannot accept someone else's invitation
r = await api(stranger, "POST", "/api/buzzy/team/accept", { token });
check(
  "BZ-F041 wrong signed-in account cannot accept (403 wrong_account)",
  r.status === 403 && r.json?.code === "wrong_account",
  `status ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`,
);

// 3. invited account accepts
r = await api(member, "POST", "/api/buzzy/team/accept", { token });
check(
  "BZ-F041 invited account accepts and activates membership",
  r.status === 200 && r.json?.joined?.role === "member",
  JSON.stringify(r.json).slice(0, 200),
);

// 4. single use
r = await api(member, "POST", "/api/buzzy/team/accept", { token });
check("BZ-F041 invitation is single-use (409 already_used)", r.status === 409 && r.json?.code === "already_used", `status ${r.status}`);
r = await api(owner, "POST", "/api/buzzy/team/accept", { token: "nope-not-a-token" });
check("BZ-F041 unknown invitation token → 404", r.status === 404, `status ${r.status}`);

// 5. scoped access — member sees the OWNER's work with their own sign-in
member = await selectAccount(member, ownerAccountId);
r = await api(member, "GET", "/api/buzzy/team/scope");
const mScope = r.json ?? {};
check(
  "BZ-F041 member scope resolves to the owner's account",
  r.status === 200 && mScope.acting?.accountId && mScope.acting.accountId !== "self" &&
    mScope.acting?.role === "member",
  JSON.stringify(mScope).slice(0, 250),
);
check(
  "BZ-F041 member sees the owner's job (shared without sharing credentials)",
  (mScope.visible?.jobs ?? 0) >= 1,
  JSON.stringify(mScope.visible),
);
check(
  "BZ-F041 member can draft but CANNOT accept or send",
  (mScope.can ?? []).includes("draft") &&
    (mScope.cannot ?? []).some((c) => c.action === "accept_document") &&
    (mScope.cannot ?? []).some((c) => c.action === "send_outbound"),
  JSON.stringify(mScope.can),
);
check(
  "BZ-F041 refusals carry a plain-language reason, not a bare 403",
  (mScope.cannot ?? []).every((c) => typeof c.reason === "string" && c.reason.length > 20),
  JSON.stringify(mScope.cannot).slice(0, 200),
);

// 6. role enforcement on real actions
r = await api(member, "POST", "/api/buzzy/team/invite", { email: strangerEmail });
check(
  "BZ-F041 plain member cannot invite (403 role_denied)",
  r.status === 403 && r.json?.code === "role_denied",
  `status ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`,
);
r = await api(member, "DELETE", `/api/buzzy/team/${memberId}`, {});
check("BZ-F041 plain member cannot revoke (403)", r.status === 403, `status ${r.status}`);

// 7. admin can run the work but not delete the account
r = await api(owner, "POST", "/api/buzzy/team/invite", { email: adminEmail, role: "admin" });
const adminToken = (r.json?.inviteUrl ?? "").split("token=")[1] ?? "";
check("BZ-F041 owner can invite an admin", r.status === 201 && !!adminToken, JSON.stringify(r.json).slice(0, 150));
r = await api(admin, "POST", "/api/buzzy/team/accept", { token: adminToken });
check("BZ-F041 admin accepts", r.status === 200, `status ${r.status}`);
admin = await selectAccount(admin, ownerAccountId);
r = await api(admin, "GET", "/api/buzzy/team/scope");
const aScope = r.json ?? {};
check(
  "BZ-F041 admin can accept documents and send, but cannot delete the account",
  (aScope.can ?? []).includes("accept_document") && (aScope.can ?? []).includes("send_outbound") &&
    !(aScope.can ?? []).includes("delete_account"),
  JSON.stringify(aScope.can),
);

// 8. revoke removes access
r = await api(owner, "DELETE", `/api/buzzy/team/${memberId}`, {});
check("BZ-F041 owner revokes a teammate", r.status === 200 && r.json?.ok === true, JSON.stringify(r.json).slice(0, 150));
r = await api(member, "GET", "/api/buzzy/team/scope");
check("BZ-F041 revoked saved team scope is refused", r.status === 403, `status ${r.status}`);
member = await selectAccount(member, "self");
r = await api(member, "GET", "/api/buzzy/team/scope");
check(
  "BZ-F041 revoked member falls back to their OWN empty account",
  r.status === 200 && (r.json?.visible?.jobs ?? -1) === 0 && r.json?.acting?.role === "owner",
  JSON.stringify(r.json?.visible),
);
r = await api(owner, "GET", "/api/buzzy/team");
const listed = (r.json?.members ?? []).find((m) => m.id === memberId);
check("BZ-F041 revoked teammate is listed as revoked", listed?.status === "revoked", JSON.stringify(listed));
check(
  "BZ-F041 member list shows every teammate with role + status",
  (r.json?.members ?? []).length >= 2 && (r.json?.members ?? []).every((m) => m.role && m.status),
  JSON.stringify(r.json?.members).slice(0, 200),
);

// 9. negatives
r = await api(stranger, "GET", "/api/buzzy/team/scope");
check("BZ-F041 stranger sees their own empty scope, not the owner's", r.status === 200 && (r.json?.visible?.jobs ?? -1) === 0, JSON.stringify(r.json?.visible));
r = await api(stranger, "DELETE", `/api/buzzy/team/${memberId}`, {});
check("BZ-F041 stranger cannot revoke someone else's teammate (404)", r.status === 404, `status ${r.status}`);
r = await api(null, "GET", "/api/buzzy/team");
check("BZ-F041 anonymous team read → 401", r.status === 401, `status ${r.status}`);

// ── BZ-F034: team spaces + delegated approvals with caps ────────────────
// Re-invite the member (revoked above) and build a document to decide on.
r = await api(owner, "POST", "/api/buzzy/team/invite", { email: memberEmail, role: "member" });
const t2 = (r.json?.inviteUrl ?? "").split("token=")[1] ?? "";
const mem2 = r.json?.member?.id;
r = await api(member, "POST", "/api/buzzy/team/accept", { token: t2 });
member = await selectAccount(member, ownerAccountId);
check("BZ-F034 re-invited member rejoins", r.status === 200, `status ${r.status}`);

// Owner creates a space (company), a job in it, and a document to decide.
r = await api(owner, "POST", "/api/buzzy/companies", { name: `Space ${run}`, oneLiner: "Team space test" });
const spaceId = r.json?.company?.id;
check("BZ-F034 owner creates a business space", r.status === 201 && typeof spaceId === "string", JSON.stringify(r.json).slice(0, 150));
await api(owner, "POST", "/api/buzzy/chat", { jobId: ownerJob, message: "The challenge is comparing supplier quotes", attemptId: `att_${run}_f034a` });
r = await api(owner, "POST", "/api/buzzy/chat", { jobId: ownerJob, message: "That's everything — draft it", attemptId: `att_${run}_f034b` });
check("setup: owner chat turn produced a draft", r.json?.draft === true || r.status === 200, `status ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`);
r = await api(owner, "GET", `/api/buzzy/documents`);
const ownerDoc = (r.json?.documents ?? [])[0];
const ownerDocId = ownerDoc?.id;
const reviewedVersion = ownerDoc?.current_version;
check("setup: owner has a document to decide on", typeof ownerDocId === "string", JSON.stringify(r.json).slice(0, 200));

r = await api(member, "GET", "/api/buzzy/documents");
check("BZ016 ordinary document-list request inherits the selected team", r.status === 200 && (r.json?.documents ?? []).some(d => d.id === ownerDocId), `status ${r.status}`);

// Without a delegation the member cannot accept it.
r = await api(member, "POST", `/api/buzzy/documents/${ownerDocId}/decision`, { action: "accept", version: reviewedVersion });
check(
  "BZ-F034 member WITHOUT delegation cannot accept the owner's document (403)",
  r.status === 403 && r.json?.code === "role_denied",
  `status ${r.status} ${JSON.stringify(r.json).slice(0, 150)}`,
);
check(
  "BZ-F034 refusal explains which authority is missing",
  /reserved|needs the owner/i.test(r.json?.error ?? ""),
  r.json?.error,
);

// Grant accept_document in THIS space, capped at 500.00.
r = await api(owner, "POST", `/api/buzzy/team/${mem2}/delegations`, {
  action: "accept_document", companyId: spaceId, maxAmountCents: 50000, expiresInDays: 3,
});
const delegationId = r.json?.delegation?.id;
check(
  "BZ-F034 owner delegates accept_document in one space with a cap",
  r.status === 201 && typeof delegationId === "string" && r.json?.delegation?.maxAmountCents === 50000,
  JSON.stringify(r.json).slice(0, 250),
);
check(
  "BZ-F034 delegation note states the action and cap plainly",
  /capped at 500\.00/.test(r.json?.note ?? ""),
  r.json?.note,
);

// A delegation for one action must not leak into another.
r = await api(member, "POST", `/api/buzzy/documents/${ownerDocId}/outbound`, { recipient: "x@example.test" });
check(
  "BZ-F034 delegation for accept does NOT grant sending",
  r.status === 403 || r.status === 404,
  `status ${r.status}`,
);

// With the delegation, accepting works (document is unscoped, delegation is
// space-scoped: that mismatch must refuse — proving the space check is real).
r = await api(member, "POST", `/api/buzzy/documents/${ownerDocId}/decision`, { action: "accept", version: reviewedVersion });
check(
  "BZ-F034 space-scoped delegation does not apply to work outside that space",
  r.status === 403 && /different business space/i.test(r.json?.error ?? ""),
  `status ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`,
);

// Revoke it, then grant an account-wide one — now accepting is allowed.
r = await api(owner, "DELETE", `/api/buzzy/team/delegations/${delegationId}`);
check("BZ-F034 owner can revoke a delegation", r.status === 200 && r.json?.ok === true, `status ${r.status}`);
r = await api(owner, "POST", `/api/buzzy/team/${mem2}/delegations`, { action: "accept_document" });
const wideDelegation = r.json?.delegation?.id;
check("BZ-F034 owner grants account-wide delegation", r.status === 201, JSON.stringify(r.json).slice(0, 150));
r = await api(member, "POST", `/api/buzzy/documents/${ownerDocId}/decision`, { action: "accept", version: reviewedVersion });
check(
  "BZ-F034 delegated member CAN accept within their delegation",
  r.status === 200 && r.json?.decision?.action === "accept",
  `status ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`,
);

// Listing shows the live delegation and the delegatable action set.
r = await api(owner, "GET", `/api/buzzy/team/${mem2}/delegations`);
check(
  "BZ-F034 delegation list shows the grant and what can be delegated",
  (r.json?.delegations ?? []).some((d) => d.id === wideDelegation) &&
    (r.json?.delegatable ?? []).includes("send_outbound"),
  JSON.stringify(r.json).slice(0, 200),
);
r = await api(member, "GET", `/api/buzzy/team/${mem2}/delegations`);
check(
  "BZ-F034 delegated member can see the delegations that govern them",
  r.status === 200 && (r.json?.delegations ?? []).length >= 1,
  `status ${r.status}`,
);
r = await api(stranger, "GET", `/api/buzzy/team/${mem2}/delegations`);
check("BZ-F034 stranger cannot list another account's delegations (404)", r.status === 404, `status ${r.status}`);
r = await api(stranger, "POST", `/api/buzzy/team/${mem2}/delegations`, { action: "send_outbound" });
check("BZ-F034 stranger cannot grant a delegation (404)", r.status === 404, `status ${r.status}`);

stub.close();
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
