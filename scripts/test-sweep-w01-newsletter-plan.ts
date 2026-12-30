/**
 * W-01 — a newsletter PLANNING turn must not be read as an image turn (buzzygrok
 * #20328 item 5).
 *
 * A person asks for a one-week project plan to launch a monthly newsletter, with
 * milestones by day and a single next action. The model runs plan_dates and its
 * plan naturally talks about the work (banners, logos, posters). Before the fix,
 * the honest-artifact guard's broad claimsImage() matched one of those plan
 * sentences (an image noun next to a claim verb) and — because a plan_dates turn
 * renders no document — replaced the WHOLE plan with the image-turn apology:
 *
 *   "I did not produce an image on that turn — nothing was rendered and nothing
 *    was saved. Ask me to draw it and I will."
 *
 * The guard now strips only the claiming sentence and keeps the turn's real plan
 * text (the same shape deliveryClaims.ts uses for Library claims). This runs the
 * whole turn hermetically: a local stand-in gateway answers with realistic plan
 * text, no network, no spend. The reply must NOT be the image apology and must
 * still carry the plan and the single next action.
 *
 * Run: npx tsx scripts/test-sweep-w01-newsletter-plan.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";

const PLAN_ANSWER =
  "Here's your one-week plan to launch your monthly newsletter, with a banner and logo for the header:\n" +
  "Days 1–2: set up the subscriber list and the welcome email.\n" +
  "Days 3–4: write issue one.\n" +
  "Day 5: design a poster for the bakery window.\n" +
  "Your single next action today: create the subscriber signup page.";

let failures = 0;
function check(ok: unknown, what: string) {
  try {
    assert.ok(ok, what);
    console.log("  ok   " + what);
  } catch (e: any) {
    failures += 1;
    console.log("  FAIL " + what + " — " + e.message);
  }
}

function handleGateway(req: any, res: any, body: string) {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ object: "list", data: [{ id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } }] }),
    );
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  if (payload?.stream === true) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const frame = (o: unknown) => res.write("data: " + JSON.stringify(o) + "\n\n");
    frame({ model, choices: [{ delta: { content: PLAN_ANSWER } }] });
    frame({ model, choices: [{ delta: {}, finish_reason: "stop" }] });
    frame({ model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } });
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      model,
      choices: [{ message: { role: "assistant", content: PLAN_ANSWER }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
  );
}

const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (c: string) => { body += c; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const port = (gateway.address() as { port: number }).port;

// Before llm.ts is imported: it reads the endpoint at module load.
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + port;
process.env.BZ_CHAT_KEY = "stand-in";
process.env.BZ_CHAT_MODEL = "m-primary";

const server = await import("../src/lib/buzzy/server");

// ── a whole turn, hermetically ─────────────────────────────────────────────
const MESSAGE =
  "Help me plan a one-week project to launch a monthly newsletter for my bakery. " +
  "Give me the milestones by day and tell me the single next action I should take today.";
console.log("\nnewsletter-planning turn:");
let turn: any = null;
try {
  turn = await server.chatLoop({ userId: "u_w01", jobId: null, sessionId: null, message: MESSAGE });
} catch (e: any) {
  console.log("  FAIL chatLoop threw: " + String(e?.stack ?? e).split("\n").slice(0, 4).join(" "));
  failures += 1;
}

const reply: string = turn?.reply ?? "";
if (!reply) check(false, "the turn answered");
check(/did not produce an image/.test(reply) === false, "the reply is NOT the image-turn apology");
check(/(set up the subscriber list|Days 1–2|write issue one)/.test(reply), "the plan's milestones are delivered");
check(/next action|subscriber signup page/.test(reply), "the single next action for today is kept");
check(/bakery window|poster/.test(reply), "the plan's own content (a poster for the bakery) survives");

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall w-01 newsletter-plan checks passed");
process.exit(failures ? 1 : 0);
