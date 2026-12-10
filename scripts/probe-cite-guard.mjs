// The reply the person sees must not contain BeeZilla's own instructions.
//
// Signed-in QA of 8074514 (2026-11-30): the web pre-pass named the page to cite under
// a "CITE:" marker, and the reply read "CITE: https://…"; a fresh chat asked "What is
// Colony?" and the answer ended with an invented "What I assumed for you:" list.
//
// This probe drives the real route — built server, real session, real /api/buzzy/chat —
// with a stand-in model that answers exactly the way the live one did, and asserts on
// the ChatResponse the page renders:
//   * no "CITE:" in the visible reply, the URL still there;
//   * no assumptions list on a turn that only answered a question;
//   * the same reply keeps a list on a turn that really did the work.
//
// The model is a stand-in: this proves the harness, not model quality.
//
// usage: node scripts/probe-cite-guard.mjs <origin>   (BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl)
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8249").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}

// ── the stand-in model: two shapes, chosen by the ask ────────────────────────
// A question about a plan comes back with the marker and an invented list (what the
// live model did). A request to build something comes back with a real list, which
// must survive.
const CITED =
  "A banked reset restores Codex usage on your current plan: Plus and Business Standard " +
  "get the 5-hour and weekly allowances. Pro 100, Pro 200 and Pro 500 get the weekly allowance.\n\n" +
  "CITE: https://help.openai.com/en/articles/20001498-how-banked-codex-resets-work\n\n" +
  "What I assumed for you:\n- You are on a paid plan\n- You want the monthly allowance";

const BUILT =
  "Here is your launch plan: Home, Services, Booking, and a contact page.\n\n" +
  "What I assumed for you:\n- Four pages\n- Warm colours";

// CR-41 (room 13696): a read_table answer ended with a Source line for a page
// nobody opened, on a turn whose only tool was the person's own CSV.
const TABLE =
  "The file has 3 columns (name, amount, date) and 12 rows. Top row: Acme, 1200.00, 2026-11-02.\n\n" +
  "Source: https://docs.python.org/3/library/csv.html";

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
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const lastUser = [...(body.messages || [])].reverse().find((m) => m && m.role === "user");
    const ask = String(typeof lastUser?.content === "string" ? lastUser.content : "").toLowerCase();
    const table = /\bcsv\b|xlsx|spreadsheet/.test(ask);
    const built = !table && /\b(write|draft|build|make|design|create)\b/.test(ask);
    const text = table ? TABLE : built ? BUILT : CITED;
    console.log(`[stand-in] ${body.stream ? "stream" : "buffered"} -> ${table ? "TABLE" : built ? "BUILT" : "CITED"}`);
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

async function devSignIn() {
  const email = `probe-cite-${Date.now().toString(36)}@test.local`;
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
        try {
          mail = JSON.parse(line);
        } catch {
          continue;
        }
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

let cookie = "";
try {
  cookie = await devSignIn();
  console.log("signed in");
} catch (err) {
  console.log(`FAIL  sign-in — ${err.message}`);
  model.close();
  process.exit(1);
}

async function chat(message) {
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message, attemptId: `probe-${Date.now().toString(36)}` }),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`chat answered ${res.status}, not JSON: ${text.slice(0, 200)}`);
  }
  if (!json.ok) throw new Error(`chat failed ${res.status}: ${json.error || text.slice(0, 200)}`);
  return json.reply;
}

try {
  const asked = await chat("Which ChatGPT plan do I need for banked Codex resets?");
  console.log("\nreply to the plan question:\n" + asked.split("\n").map((l) => "  | " + l).join("\n") + "\n");
  check("the internal CITE marker is not in the visible reply", !/CITE:/i.test(asked), asked);
  check("the page that was cited is still named", asked.includes("help.openai.com"), asked);
  check("no invented assumptions list on a plain answer", !/what i assumed|^assumptions:/im.test(asked), asked);

  const built = await chat("Write a launch plan for my bakery's website");
  console.log("\nreply to the build request:\n" + built.split("\n").map((l) => "  | " + l).join("\n") + "\n");
  check("a turn that did the work keeps its assumptions list", /what i assumed for you:/i.test(built), built);
  check("and that reply carries no marker either", !/CITE:/i.test(built), built);

  // CR-41: the same reply shape as the QA of 337de917 — a table answer ending with
  // a page nothing opened. The guard must remove the source line and keep the rows.
  const table = await chat("What's in qa-table-2026-11-30.csv? Read the csv and tell me the columns.");
  console.log("\nreply to the table question:\n" + table.split("\n").map((l) => "  | " + l).join("\n") + "\n");
  check("a made-up source is not in the visible reply", !/docs\.python\.org/i.test(table), table);
  check("the table answer itself survives", /3 columns/i.test(table), table);
} catch (err) {
  check("the chat turn ran", false, err.message);
}

model.close();
console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("cite guard: all checks passed");
process.exit(0);
