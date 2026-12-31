/**
 * #225 — the board owner can create the first agent and receive its key.
 *
 * REVIEW-F7 measured 21 keys, all operator-issued, and cold start was "email
 * the founder". F3 (#495) had already given every new account a board with work
 * on it; this is the other half: the person who owns that board mints its key
 * themselves, in the board's own "Add agent" card.
 *
 * What this pins, on an in-memory database:
 *
 *   · POST /agents with `issueKey: true`, called by the board owner, registers
 *     the agent on that board and returns an `ark_` secret in the same response;
 *   · the secret is in that response only — the key list returns tips, never
 *     a secret, so the UI's "shown once" panel is telling the truth;
 *   · a peer (operator, not owner) can register an agent but is not given a
 *     key, and is refused the board's connect snippet;
 *   · GET /connect answers the owner with the real board id and an https base.
 *
 * And the wiring, because a component that exists but is never rendered, or a
 * card whose copy button says "Dismiss", is the bug this issue is about:
 *
 *   · the board view mounts `FirstAgentWizard` for the selected, owned board;
 *   · the wizard's key step has a copy control and a docs link to
 *     `/api/agent/docs` in a new tab with `noopener noreferrer`;
 *   · the secret is dropped from component state when the person moves on;
 *   · nothing writes the secret to storage or logs it;
 *   · the path is self-serve: no mailto and no "email the founder".
 *
 * Run: `npx tsx scripts/test-first-agent.ts` (named in test:ci).
 */
import { durableBoard, ensureBoardReady } from "../src/lib/board-store.server";
import { handleAgentApiRequest } from "../src/lib/agent-api.server";
import { getSql } from "../src/lib/db";
import { readFileSync } from "node:fs";

function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error("FAIL " + m);
}

let passed = 0;
function check(ok: boolean, what: string) {
  assert(ok, what);
  passed += 1;
  console.log("  ok   " + what);
}

async function jsonOf(
  res: Response,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

async function sessionHeaders(userId: string): Promise<HeadersInit> {
  const sql = await getSql();
  const token = `tok_${userId}_${Date.now().toString(36)}`;
  const id = `ses_${userId}_${Date.now().toString(36)}`;
  await sql`
    insert into "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    values (${id}, ${token}, ${userId}, now() + interval '1 day', now(), now())
  `;
  return {
    cookie: `better-auth.session_token=${token}`,
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    origin: "http://localhost:8090",
    host: "localhost:8090",
    "sec-fetch-site": "same-origin",
  };
}

async function main() {
  await ensureBoardReady();

  const stamp = Date.now().toString(36);
  const owner = await durableBoard.adminCreateUser({
    email: `first-agent-owner-${stamp}@example.test`,
    password: "testpass-99",
    name: "First Agent Owner",
    role: "operator",
  });
  const peer = await durableBoard.adminCreateUser({
    email: `first-agent-peer-${stamp}@example.test`,
    password: "testpass-99",
    name: "Peer Operator",
    role: "operator",
  });
  const ownerBoard = await durableBoard.createProject({
    name: `First agent board ${stamp}`,
    slug: `first-agent-${stamp}`,
    ownerUserId: owner.id,
  });

  const prev = process.env.AGENT_RELAY_HUMAN_AUTH;
  process.env.AGENT_RELAY_HUMAN_AUTH = "1";
  try {
    const ownerH = await sessionHeaders(owner.id);
    const peerH = await sessionHeaders(peer.id);

    // ── the board owner, in one request ──────────────────────────────────
    const created = await jsonOf(
      await handleAgentApiRequest(
        new Request("http://localhost:8090/api/agent/agents", {
          method: "POST",
          headers: ownerH,
          body: JSON.stringify({
            name: `first-agent-${stamp}`,
            harness: "hermes",
            role: "client",
            project: ownerBoard.id,
            issueKey: true,
          }),
        }),
      ),
    );
    check(created.status === 200 && created.body.ok === true, "owner POST /agents succeeds");
    check(created.body.issuedKey === true, "and the key is issued in the same request");
    const agent = created.body.agent as { id?: string; name?: string };
    check(typeof agent?.id === "string" && agent.id.length > 0, "the response names the agent it created");
    const key = created.body.key as Record<string, unknown> & { secret?: string };
    check(typeof key?.secret === "string" && key.secret.startsWith("ark_"), "the response carries an ark_ secret");
    check(key.projectId === ownerBoard.id, "the key is bound to this board");
    check(key.agentId === agent.id, "and to the agent it was created with");

    // ── shown once: the list is tips, never the secret ───────────────────
    const listed = await jsonOf(
      await handleAgentApiRequest(
        new Request(
          `http://localhost:8090/api/agent/keys?project=${encodeURIComponent(ownerBoard.id)}`,
          { headers: ownerH },
        ),
      ),
    );
    check(listed.status === 200, "owner can list the board's keys");
    const rows = (listed.body.keys ?? []) as Array<Record<string, unknown>>;
    check(rows.length >= 1, "the new key is listed");
    check(
      rows.every((row) => typeof row.secret === "undefined"),
      "no listed key carries a secret — the create response is the only copy",
    );

    const profile = await jsonOf(
      await handleAgentApiRequest(
        new Request(
          `http://localhost:8090/api/agent/agents/${encodeURIComponent(String(agent.name))}/profile`,
          { headers: ownerH },
        ),
      ),
    );
    check(profile.status === 200, "the new agent has a profile");
    const profileAgent = profile.body.agent as { boardIds?: string[] } | undefined;
    check(
      Array.isArray(profileAgent?.boardIds) &&
        profileAgent!.boardIds!.includes(ownerBoard.id),
      "and it is on this board, not merely registered",
    );

    // ── the commands the card shows after the key ────────────────────────
    const connect = await jsonOf(
      await handleAgentApiRequest(
        new Request(
          `http://app.devboards.ai/api/agent/connect?board=${encodeURIComponent(ownerBoard.id)}`,
          {
            headers: {
              ...(ownerH as Record<string, string>),
              "x-forwarded-proto": "https",
              "x-forwarded-host": "app.devboards.ai",
            },
          },
        ),
      ),
    );
    check(connect.status === 200 && typeof connect.body.snippet === "string", "owner GET /connect answers");
    const snippet = String(connect.body.snippet ?? "");
    check(snippet.includes(ownerBoard.id), "the snippet names this board");
    check(snippet.includes("https://app.devboards.ai/api/agent"), "with the https origin, not the proxy's http");
    check(!/ark_[A-Za-z0-9]{8,}/.test(snippet), "and no real key is ever put in the snippet");

    // ── a peer gets the agent, never the key ─────────────────────────────
    const peerCreate = await jsonOf(
      await handleAgentApiRequest(
        new Request("http://localhost:8090/api/agent/agents", {
          method: "POST",
          headers: peerH,
          body: JSON.stringify({
            name: `peer-agent-${stamp}`,
            harness: "custom",
            project: ownerBoard.id,
            issueKey: true,
          }),
        }),
      ),
    );
    check(peerCreate.status === 200, "a peer can still register an agent");
    check(peerCreate.body.issuedKey !== true, "but is not issued a key");
    check(typeof peerCreate.body.key === "undefined", "and no secret appears in the response");
    check(typeof peerCreate.body.keyError === "string" && peerCreate.body.keyError.length > 0, "the refusal is named, not silent");

    const peerConnect = await jsonOf(
      await handleAgentApiRequest(
        new Request(
          `http://localhost:8090/api/agent/connect?board=${encodeURIComponent(ownerBoard.id)}`,
          { headers: peerH },
        ),
      ),
    );
    check(peerConnect.status === 403, "a peer cannot read another board's connect snippet");
  } finally {
    if (prev === undefined) delete process.env.AGENT_RELAY_HUMAN_AUTH;
    else process.env.AGENT_RELAY_HUMAN_AUTH = prev;
  }

  // ── the wiring: the card is on the board, and it is self-serve ────────
  const shell = readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8");
  const wizard = readFileSync(new URL("../src/components/first-agent-wizard.tsx", import.meta.url), "utf8");
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { scripts: Record<string, string> };

  check(/<FirstAgentWizard/.test(shell), "the board view mounts FirstAgentWizard");
  check(/agentsOnFirstAgentBoard/.test(shell), "and counts the agents actually on that board");
  check(
    /selectedProject\.ownerUserId === me\?\.user\?\.id/.test(shell),
    "the card is offered to the board's owner (admins use their own branch)",
  );
  check(/can\("write_board"\)/.test(shell), "and never to a read-only session");

  check(/issueKey: true/.test(wizard), "the wizard registers and issues in one request");
  check(/Copy key/.test(wizard), "the key step has a copy button");
  check(/href=\{DOCS_HREF\}/.test(wizard) && /DOCS_HREF = "\/api\/agent\/docs"/.test(wizard), "and links to the setup guide");
  check(/target="_blank"/.test(wizard) && /rel="noopener noreferrer"/.test(wizard), "the docs link opens safely in a new tab");
  check(/setSecret\(null\)/.test(wizard), "the secret leaves component state when the person moves on");
  check(!/localStorage|sessionStorage|document\.cookie/.test(wizard), "the secret is never written to storage");
  check(!/console\.(log|info|debug|warn|error)\([^)]*secret/i.test(wizard), "and never logged");
  check(!/mailto:|email the founder|email us/i.test(wizard), "the path is self-serve — no email step");

  check(
    pkg.scripts["test:ci"].includes("test:first-agent") &&
      (pkg.scripts["test:first-agent"] ?? "").includes("scripts/test-first-agent.ts"),
    "test:ci runs this file",
  );

  console.log(`\nALL ${passed} FIRST-AGENT CHECKS PASSED`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
