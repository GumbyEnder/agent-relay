// Sessionless E2E on the FIXED head (room 15704): the CI probe's own turn shape,
// plus the response contract the held head broke.
//   1. a sessionless build request goes straight to the work (no offer),
//      carries the assumptions list, and returns the minted sessionId;
//   2. a sessionless agent-work request skips the budget question too;
//   3. a second turn that ECHOES the returned sessionId arrives with a thread
//      and may be offered questions again — decisions key on the arrived id.
// usage: node scripts/probe-sessionless-decisions.mjs <origin>
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8247").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

// the same stand-in model as probe-cite-guard.mjs: a built thing answers with
// the work and its assumptions list, everything else with the cited shape.
const BUILT =
  "Here is your launch plan: Home, Services, Booking, and a contact page.\n\n" +
  "What I assumed for you:\n- Four pages\n- Warm colours";
const CITED =
  "A banked reset restores Codex usage on your current plan: Plus and Business Standard " +
  "get the 5-hour and weekly allowances.\n\n" +
  "CITE: https://help.openai.com/en/articles/20001498-how-banked-codex-resets-work\n\n" +
  "What I assumed for you:\n- You are on a paid plan\n- You want the monthly allowance";
const model = createServer((req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
    return;
  }
  if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(raw); } catch { body = {}; }
    const lastUser = [...(body.messages || [])].reverse().find((m) => m && m.role === "user");
    const ask = String(typeof lastUser?.content === "string" ? lastUser.content : "").toLowerCase();
    const built = /\b(write|draft|build|make|design|create)\b/.test(ask);
    const text = built ? BUILT : CITED;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "stand-in",
        object: "chat.completion",
        model: body.model || "stand-in",
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }),
    );
  });
});
const modelPort = await new Promise((resolve) =>
  model.listen(Number(process.env.STAND_IN_PORT || 8250), "127.0.0.1", () => resolve(model.address().port)),
);
console.log(`stand-in model on ${modelPort}`);

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}

async function devSignIn() {
  const email = `probe-sess-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

async function chat(body) {
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`chat answered ${res.status}, not JSON: ${text.slice(0, 200)}`); }
  if (!json.ok) throw new Error(`chat failed ${res.status}: ${json.error || text.slice(0, 200)}`);
  return json;
}

let cookie = "";
try {
  cookie = await devSignIn();
  console.log("signed in");
} catch (err) {
  console.log(`FAIL  sign-in — ${err.message}`);
  process.exit(1);
}

// 1. the CI probe's own build request, sessionless
const built = await chat({ message: "Write a launch plan for my bakery's website", attemptId: `probe-${Date.now().toString(36)}` });
console.log("\nreply to the sessionless build request:\n" + built.reply.split("\n").map((l) => "  | " + l).join("\n"));
check("the sessionless build request went straight to the work", !/which do you prefer\?/i.test(built.reply), built.reply);
check("no offer/question choice on the response", !built.choice, JSON.stringify(built.choice ?? null));
check("the work keeps its assumptions list", /what i assumed for you:/i.test(built.reply), built.reply);
check("the response reports the minted session", /^sess_[0-9a-f]{20}$/.test(built.sessionId || ""), String(built.sessionId));

// 2. agent work, sessionless: the budget question must not stop it either
const research = await chat({ message: "Write a research report on London bakery competitors using your agents", attemptId: `probe-${Date.now().toString(36)}` });
console.log("\nreply to the sessionless agent-work request:\n  | " + research.reply.split("\n").slice(0, 3).join("\n  | "));
check("the sessionless agent-work request skipped the budget question", !/how much|budget|spend/i.test(research.reply.split("\n")[0] || ""), research.reply.slice(0, 200));
check("no budget choice on the response", !research.choice, JSON.stringify(research.choice ?? null));
check("it reports its own minted session", /^sess_[0-9a-f]{20}$/.test(research.sessionId || "") && research.sessionId !== built.sessionId, String(research.sessionId));

// 3. echoing the sessionId back: the thread exists, so the one-mode policy applies again
const thread = await chat({ message: "Write a launch plan for my flower shop's website", attemptId: `probe-${Date.now().toString(36)}`, sessionId: built.sessionId });
console.log("\nreply to the same request WITH a session:\n  | " + thread.reply.split("\n")[0]);
check("a turn that arrived with the session may be offered questions again", thread.choice?.kind === "offer" || thread.oneMode, JSON.stringify({ choice: thread.choice ?? null, oneMode: thread.oneMode ?? null }));

console.log("");
model.close();
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("ALL SESSIONLESS-DECISION CHECKS PASSED");
