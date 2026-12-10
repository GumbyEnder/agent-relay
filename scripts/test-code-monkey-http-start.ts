/**
 * POST /api/buzzy/code { action: "start" } carries the stakes BeeZilla already read.
 *
 * The leftover recorded in docs/beezilla/CODE-MONKEY.md (PR #470, issue #465): the card can
 * never sit below one mode's reading of the request, but only the Talk tool handed that
 * reading over — the HTTP start action had no field for it, so an API client that already
 * held the reading (`requestStakes`) had to drop it and the card settled its own stakes.
 *
 * This test drives the real route handler (not just the function behind it), signed in:
 *   1. a play card on a request read as product, started over HTTP with minStakes "product":
 *      200, the card is product, says why, keeps the model's proposal in stakesRaisedFrom,
 *      and its steps get product care (a video, which play work does not ask for);
 *   2. no minStakes: the card settles its own stakes, exactly as before;
 *   3. minStakes "play" on a product card: never lowers it;
 *   4. minStakes null: same as absent;
 *   5. minStakes "high" (not a tier): refused 400 bad_request, and nothing is created
 *      — the reading is never silently dropped.
 *
 * Run: npx tsx scripts/test-code-monkey-http-start.ts
 */
import { durableBoard, ensureBoardReady } from "../src/lib/board-store.server";
import { getSql } from "../src/lib/db";
import { reviewPolicy, type Stakes } from "../src/lib/buzzy/codeMonkey";
import codeRoute from "../src/lib/buzzy/codeMonkey.nitro";

process.env.BZ_CODE_HARNESS = "claude_code";
process.env.BZ_CODE_REVIEW_HARNESS = "codex";

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail !== undefined ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  }
}

type StartBody = {
  ok?: boolean;
  jobId?: string;
  project?: { card: { stakes: Stakes; stakesWhy?: string; making?: string }; stakesRaisedFrom?: Stakes; slices?: { proofWanted: string[] }[] };
  code?: string;
  error?: string;
};

async function main() {
  await ensureBoardReady();
  const sql = await getSql();
  const stamp = Date.now().toString(36);
  const owner = await durableBoard.adminCreateUser({
    email: `cm-http-${stamp}@example.test`,
    password: "testpass-99",
    name: "CM HTTP",
    role: "operator",
  });
  const token = `tok_cmhttp_${stamp}`;
  await sql`
    insert into "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    values (${`ses_cmhttp_${stamp}`}, ${token}, ${owner.id}, now() + interval '1 day', now(), now())
  `;
  const headers = new Headers({
    cookie: `better-auth.session_token=${token}`,
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    host: "localhost:8090",
    origin: "http://localhost:8090",
  });

  /** A minimal h3 event: the handler reads method, path, node.req.headers and req.text(). */
  function eventFor(method: string, path: string, body?: unknown) {
    return {
      method,
      path,
      node: { req: { method, headers, url: path } },
      req: { method, headers, text: async () => (body === undefined ? "" : JSON.stringify(body)) },
    } as any;
  }

  const words = "Build me a page that lists my reading notes so I can search them. Keep it under $10.";
  const card = {
    making: "a page for my reading notes",
    why: "so I can find a note again in seconds",
    forWhom: "me",
    outcome: "I find any note by typing a word",
    doneWhen: ["Typing a word shows only the notes that have it"],
    stakes: "play",
  };
  const slices = [{ key: "s1", title: "Search my notes", shows: "type a word in the box", doneWhen: ["Typing a word shows only matching notes"] }];

  const start = (extra: Record<string, unknown>) => codeRoute(eventFor("POST", "/api/buzzy/code", { action: "start", card, slices, words, budgetDollars: 10, ...extra }));
  const jobs = async () => Number((await sql<{ n: string }>`SELECT count(*)::text AS n FROM buzzy_jobs WHERE user_id = ${owner.id}`)[0].n);

  console.log("1. the reading handed over the HTTP start action is a floor under the card:");
  const raisedRes = await start({ minStakes: "product" });
  const raised = (await raisedRes.json()) as StartBody;
  check("started over HTTP with 200", raisedRes.status === 200 && raised.ok === true && Boolean(raised.jobId), { status: raisedRes.status, body: raised });
  check(
    "the play card became product and says why",
    raised.project?.card.stakes === "product" && /read the request as product work/.test(raised.project?.card.stakesWhy ?? ""),
    raised.project?.card,
  );
  check("the model's proposal is kept as stakesRaisedFrom", raised.project?.stakesRaisedFrom === "play", raised.project?.stakesRaisedFrom);
  check(
    "…and its steps get product care (a video of it working, which play work does not ask for)",
    reviewPolicy(raised.project?.card.stakes ?? "play", "two-way").proof.includes("video") && !reviewPolicy("play", "two-way").proof.includes("video"),
  );
  check(
    "…the step's own work order asks for that recording",
    (raised.project?.slices?.[0]?.proofWanted ?? []).some((w) => /screen recording/i.test(w)),
    raised.project?.slices?.[0]?.proofWanted,
  );

  console.log("2. no reading handed over: settled as before (the field is optional):");
  const plainRes = await start({});
  const plain = (await plainRes.json()) as StartBody;
  check("started over HTTP without minStakes", plainRes.status === 200 && plain.project?.card.stakes === "play", { status: plainRes.status, card: plain.project?.card });
  check("no raise is claimed", plain.project?.stakesRaisedFrom === undefined, plain.project?.stakesRaisedFrom);
  const nullRes = await start({ minStakes: null });
  const nulled = (await nullRes.json()) as StartBody;
  check("minStakes null is the same as absent", nullRes.status === 200 && nulled.project?.card.stakes === "play" && nulled.project?.stakesRaisedFrom === undefined, { status: nullRes.status, card: nulled.project?.card });

  console.log("3. a lower reading never lowers the card:");
  const keepRes = await codeRoute(
    eventFor("POST", "/api/buzzy/code", { action: "start", card: { ...card, stakes: "product" }, slices, words, budgetDollars: 10, minStakes: "play" }),
  );
  const kept = (await keepRes.json()) as StartBody;
  check("product stays product, no raise claimed", keepRes.status === 200 && kept.project?.card.stakes === "product" && kept.project?.stakesRaisedFrom === undefined, kept.project?.card);

  console.log("4. a value that is not a tier is refused, never silently dropped:");
  const jobsBeforeBad = await jobs();
  const badRes = await start({ minStakes: "high" });
  const bad = (await badRes.json()) as StartBody;
  check("400 bad_request", badRes.status === 400 && bad.code === "bad_request", { status: badRes.status, body: bad });
  check("nothing was created for the bad call", (await jobs()) === jobsBeforeBad, { before: jobsBeforeBad, after: await jobs() });

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nall checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
