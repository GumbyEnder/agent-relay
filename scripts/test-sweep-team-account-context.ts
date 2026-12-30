/** BZ016: joining teams must never take away control of your own account. */
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DEFAULT_PLAN = "pro";
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("BZ016 regression permits no external requests"); }) as typeof fetch;
const { getSql, getPglite } = await import("../src/lib/db");

try {
  const handler = (await import("../src/lib/buzzy/chat.nitro")).default;
  const app = new H3().all("/**", handler);
  const sql = await getSql();
  for (const id of ["member", "owner-a", "owner-b", "stranger"]) {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, ${id}, ${id + "@bz016.test"}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${id + "-session"}, ${id + "-token"}, ${id}, now() + interval '1 day', now(), now())`;
  }
  const cookies = new Map<string, string>();
  const call = async (user: string, method: string, path: string, body?: unknown) => {
    const response = await app.fetch(new Request(`http://127.0.0.1:48764${path}`, {
      method, headers: { authorization: `Bearer ${user}-token`, "content-type": "application/json", cookie: cookies.get(user) || "" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const selectedCookie = response.headers.getSetCookie().find(c => c.startsWith("bz_team_account="));
    if (selectedCookie) cookies.set(user, selectedCookie.split(";")[0]);
    return { status: response.status, data: await response.json() };
  };
  const invite = async (owner: string, email: string, role = "member", suffix = "") => {
    const result = await call(owner, "POST", `/api/buzzy/team/invite${suffix}`, { email, role });
    assert.equal(result.status, 201, JSON.stringify(result));
    return result.data;
  };
  const join = async (owner: string, role: string) => {
    const invitation = await invite(owner, "member@bz016.test", role);
    const result = await call("member", "POST", "/api/buzzy/team/accept", {
      token: new URL(invitation.inviteUrl, "http://local.test").searchParams.get("token"),
    });
    assert.equal(result.status, 200);
    return invitation.member.id;
  };
  // A person already has their own teammates before accepting two invitations.
  const ownTeammate = await invite("member", "own-teammate@bz016.test");
  const membershipA = await join("owner-a", "member");
  assert.equal((await call("member", "GET", "/api/buzzy/team")).data.acting.role, "owner", "joining as a plain member cannot remove own permissions");
  await join("owner-b", "admin");
  let result = await call("member", "GET", "/api/buzzy/team");
  assert.equal(result.data.acting.accountId, "member", "accepting invitations must leave your own account selected");
  assert.equal(result.data.acting.isOwner, true);
  assert.deepEqual(result.data.members.map((m: { id: string }) => m.id), [ownTeammate.member.id]);
  assert.equal(result.data.accounts.length, 3, "the choice includes self and BOTH active teams");
  assert.equal(result.data.accounts.find((a: { accountId: string }) => a.accountId === "owner-a").email, "owner-a@bz016.test");
  await invite("member", "after-joining@bz016.test");
  assert.equal((await call("member", "DELETE", `/api/buzzy/team/${ownTeammate.member.id}?owner=self`)).status, 200);
  console.log("PASS own account remains manageable after joining multiple teams");

  // Explicit selection drives both the list and EVERY management operation.
  result = await call("member", "GET", "/api/buzzy/team?owner=owner-a");
  assert.equal(result.data.acting.role, "member");
  assert.equal(result.data.acting.canManageTeam, false);
  assert.ok(result.data.members.some((m: { id: string }) => m.id === membershipA));
  assert.ok(!result.data.members.some((m: { email: string }) => m.email === "after-joining@bz016.test"));
  assert.equal((await call("member", "POST", "/api/buzzy/team/invite?owner=owner-a", { email: "denied@bz016.test" })).status, 403);
  const adminInvite = await invite("member", "admin-invite@bz016.test", "reviewer", "?owner=owner-b");
  assert.equal((await sql`SELECT owner_user_id FROM buzzy_team_members WHERE id = ${adminInvite.member.id}`)[0].owner_user_id, "owner-b");
  assert.equal((await call("member", "DELETE", `/api/buzzy/team/${adminInvite.member.id}?owner=owner-b`)).status, 200);
  const delegated = await call("member", "POST", `/api/buzzy/team/${membershipA}/delegations?owner=owner-a`, { action: "accept_document" });
  assert.equal(delegated.status, 403);
  const ownGrantTarget = await invite("member", "stranger@bz016.test");
  const token = new URL(ownGrantTarget.inviteUrl, "http://local.test").searchParams.get("token");
  assert.equal((await call("stranger", "POST", "/api/buzzy/team/accept", { token })).status, 200);
  const grant = await call("member", "POST", `/api/buzzy/team/${ownGrantTarget.member.id}/delegations?owner=self`, { action: "accept_document" });
  assert.equal(grant.status, 201, JSON.stringify(grant));
  assert.equal((await call("member", "GET", `/api/buzzy/team/${ownGrantTarget.member.id}/delegations?owner=self`)).data.delegations.length, 1);
  assert.equal((await call("member", "DELETE", `/api/buzzy/team/delegations/${grant.data.delegation.id}?owner=self`)).status, 200);
  const teamGrantTarget = await invite("owner-b", "stranger@bz016.test");
  const teamToken = new URL(teamGrantTarget.inviteUrl, "http://local.test").searchParams.get("token");
  assert.equal((await call("stranger", "POST", "/api/buzzy/team/accept", { token: teamToken })).status, 200);
  const teamGrant = await call("member", "POST", `/api/buzzy/team/${teamGrantTarget.member.id}/delegations?owner=owner-b`, { action: "accept_document" });
  assert.equal(teamGrant.status, 201, JSON.stringify(teamGrant));
  assert.equal((await call("member", "GET", `/api/buzzy/team/${teamGrantTarget.member.id}/delegations?owner=owner-b`)).data.delegations.length, 1);
  assert.equal((await call("member", "GET", `/api/buzzy/team/${teamGrantTarget.member.id}/delegations?owner=self`)).status, 404);
  assert.equal((await call("member", "DELETE", `/api/buzzy/team/delegations/${teamGrant.data.delegation.id}?owner=owner-b`)).status, 200);
  console.log("PASS lists, invites, revocations and delegations use the chosen account and role");

  // Document decisions must also keep working for self, and for a chosen team.
  for (const owner of ["member", "owner-a", "owner-b"]) {
    await sql`INSERT INTO buzzy_documents (id, user_id, title, current_version) VALUES (${`doc_${owner}`}, ${owner}, 'Test draft', 1)`;
    await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${`doc_${owner}`}, 1, 'Test content')`;
  }
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_member/decision", { action: "accept", version: 1 })).status, 200);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-a/decision?owner=owner-a", { action: "accept", version: 1 })).status, 403);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-b/decision?owner=owner-b", { action: "accept", version: 1 })).status, 200);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-b/decision?owner=self", { action: "accept", version: 1 })).status, 404);
  const ownOutbound = await call("member", "POST", "/api/buzzy/documents/doc_member/outbound", { recipient: "local@bz016.test" });
  assert.equal(ownOutbound.status, 201);
  const approved = await call("member", "POST", `/api/buzzy/outbound/${ownOutbound.data.action.id}/approve`);
  assert.equal(approved.status, 200, JSON.stringify(approved));
  console.log("PASS own document decisions and outbound approval survive team membership; team roles still apply");

  // Browser-style persisted context: callers do not append ?owner. Reading,
  // reviewing, delegating and sending must all agree after the actual selection.
  const select = async (owner: string) => {
    const result = await call("member", "POST", "/api/buzzy/team/account", { owner });
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.ok(cookies.get("member"));
  };
  await select("owner-a");
  assert.equal((await call("member", "GET", "/api/buzzy/team/account")).data.selectedAccount, "owner-a");
  assert.equal((await call("member", "GET", "/api/buzzy/team/scope")).data.acting.accountId, "owner-a");
  assert.deepEqual((await call("member", "GET", "/api/buzzy/documents")).data.documents.map((d: { id: string }) => d.id), ["doc_owner-a"]);
  assert.equal((await call("member", "GET", "/api/buzzy/documents/doc_owner-a")).status, 200);
  assert.equal((await call("member", "GET", "/api/buzzy/documents/doc_owner-a/check-sheet")).status, 200);
  assert.equal((await call("member", "GET", "/api/buzzy/documents/doc_owner-a/pack")).status, 200);
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ('doc_owner-a', 2, 'Second version')`;
  assert.equal((await call("member", "GET", "/api/buzzy/documents/doc_owner-a/diff?from=1&to=2")).status, 200);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-a/decision", { action: "accept", version: 1 })).status, 403);
  const acceptance = await call("owner-a", "POST", `/api/buzzy/team/${membershipA}/delegations`, { action: "accept_document" });
  assert.equal(acceptance.status, 201);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-a/decision", { action: "accept", version: 1 })).status, 200);
  assert.equal((await sql`SELECT accepted_by FROM buzzy_document_versions WHERE doc_id = 'doc_owner-a'`)[0].accepted_by, "member");
  assert.equal((await call("owner-a", "DELETE", `/api/buzzy/team/delegations/${acceptance.data.delegation.id}`)).status, 200);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-a/decision", { action: "accept", version: 1 })).status, 403);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_member/decision", { action: "accept", version: 1 })).status, 404);
  console.log("PASS persisted selection drives unparameterized document reads and delegate approvals; revocation is enforced");

  const teamOutbound = await call("owner-a", "POST", "/api/buzzy/documents/doc_owner-a/outbound", { recipient: "local@bz016.test" });
  assert.equal(teamOutbound.status, 201);
  const teamActionPath = `/api/buzzy/outbound/${teamOutbound.data.action.id}`;
  assert.equal((await call("member", "POST", `${teamActionPath}/approve`)).status, 403);
  assert.equal((await call("member", "POST", `${teamActionPath}/cancel`)).status, 403);
  assert.equal((await call("member", "POST", "/api/buzzy/documents/doc_owner-a/outbound", { recipient: "local@bz016.test" })).status, 403);
  // An acceptance delegation cannot grant sending, nor can a grant in another space.
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES ('co_0123456789abcdef', 'owner-a', 'Other space')`;
  const wrongSpace = await call("owner-a", "POST", `/api/buzzy/team/${membershipA}/delegations`, { action: "send_outbound", companyId: "co_0123456789abcdef" });
  assert.equal(wrongSpace.status, 201);
  assert.equal((await call("member", "POST", `${teamActionPath}/approve`)).status, 403);
  await call("owner-a", "DELETE", `/api/buzzy/team/delegations/${wrongSpace.data.delegation.id}`);
  const sending = await call("owner-a", "POST", `/api/buzzy/team/${membershipA}/delegations`, { action: "send_outbound" });
  assert.equal(sending.status, 201);
  const teamApproved = await call("member", "POST", `${teamActionPath}/approve`);
  assert.equal(teamApproved.status, 200, JSON.stringify(teamApproved));
  assert.equal(teamApproved.data.receipt.result, "not_sent");
  assert.ok((await call("member", "GET", "/api/buzzy/outbound")).data.actions.some((a: { id: string }) => a.id === teamOutbound.data.action.id));
  const queued = await call("member", "POST", "/api/buzzy/documents/doc_owner-a/outbound", { recipient: "local@bz016.test" });
  assert.equal(queued.status, 201);
  assert.equal((await sql`SELECT user_id FROM buzzy_outbound_actions WHERE id = ${queued.data.action.id}`)[0].user_id, "owner-a");
  await call("owner-a", "DELETE", `/api/buzzy/team/delegations/${sending.data.delegation.id}`);
  assert.equal((await call("member", "POST", `/api/buzzy/outbound/${queued.data.action.id}/approve`)).status, 403);
  // Explicit self overrides the saved team for a single request without changing it.
  assert.equal((await call("member", "POST", `/api/buzzy/outbound/${ownOutbound.data.action.id}/approve?owner=self`)).status, 200);
  assert.equal((await call("member", "POST", `${teamActionPath}/approve?owner=self`)).status, 404);
  assert.equal((await call("member", "GET", "/api/buzzy/team/account")).data.selectedAccount, "owner-a");
  const badSelection = await call("member", "POST", "/api/buzzy/team/account", { owner: "stranger" });
  assert.equal(badSelection.status, 403);
  assert.equal((await call("member", "GET", "/api/buzzy/team/account")).data.selectedAccount, "owner-a");
  cookies.set("stranger", cookies.get("member")!);
  assert.equal((await call("stranger", "GET", "/api/buzzy/team/scope")).data.acting.accountId, "stranger", "another login cannot inherit the choice");
  cookies.delete("stranger");
  await select("owner-b");
  const adminPreview = await call("member", "POST", "/api/buzzy/documents/doc_owner-b/outbound", { recipient: "local@bz016.test" });
  assert.equal(adminPreview.status, 201);
  assert.equal((await call("member", "POST", `/api/buzzy/outbound/${adminPreview.data.action.id}/approve`)).status, 200);
  const adminCancel = await call("member", "POST", "/api/buzzy/documents/doc_owner-b/outbound", { recipient: "local@bz016.test" });
  assert.equal((await call("member", "POST", `/api/buzzy/outbound/${adminCancel.data.action.id}/cancel`)).status, 200);
  console.log("PASS team outbound preview/list/approve/cancel use account and role; send delegation is checked on approval; no mail sent");
  await select("owner-a");

  // An unavailable explicit choice must fail closed, never silently act on self.
  await sql`UPDATE buzzy_team_members SET status = 'revoked', member_user_id = NULL WHERE id = ${membershipA}`;
  for (const owner of ["owner-a", "stranger", "missing-account"]) {
    for (const [method, path, body] of [
      ["GET", "/api/buzzy/team"], ["GET", "/api/buzzy/team/scope"],
      ["POST", "/api/buzzy/team/invite", { email: "must-not-create@bz016.test" }],
      ["DELETE", `/api/buzzy/team/${ownGrantTarget.member.id}`],
      ["POST", `/api/buzzy/team/${ownGrantTarget.member.id}/delegations`, { action: "accept_document" }],
      ["GET", `/api/buzzy/team/${ownGrantTarget.member.id}/delegations`],
      ["DELETE", `/api/buzzy/team/delegations/${grant.data.delegation.id}`],
      ["POST", "/api/buzzy/documents/doc_member/decision", { action: "accept", version: 1 }],
    ] as const) {
      const denied = await call("member", method, `${path}?owner=${owner}`, body);
      assert.equal(denied.status, 403, `${method} ${path}: ${owner} must not fall back to self`);
      assert.equal(denied.data.code, "account_denied");
      assert.match(denied.data.error, /Choose My account/);
    }
  }
  assert.equal((await sql`SELECT id FROM buzzy_team_members WHERE email = 'must-not-create@bz016.test'`).length, 0);
  assert.equal((await call("member", "GET", "/api/buzzy/team/scope")).status, 403, "revoked saved selection cannot fall back to self");
  assert.equal((await call("member", "POST", `${teamActionPath}/approve`)).status, 403);
  assert.equal((await call("member", "GET", "/api/buzzy/documents")).status, 403);
  const unavailable = await call("member", "GET", "/api/buzzy/team/account");
  assert.equal(unavailable.data.available, false);
  assert.ok(unavailable.data.accounts.some((a: { accountId: string }) => a.accountId === "member"));
  await select("self");
  assert.equal((await call("member", "GET", "/api/buzzy/team/scope")).data.acting.accountId, "member");
  console.log("PASS revoked, unknown and unrelated accounts are refused without any fallback writes");
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
