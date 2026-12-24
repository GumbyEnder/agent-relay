// A .docx downloaded from Talk carries the brand kit saved on Profile (CR-45).
//
// QA of main 337de917 (room 13696): the kit reached only the approval-gated job
// artifact. The Download link the chat hands over is
// /api/buzzy/documents/<doc>?format=docx, which re-rendered the stored version with
// no brand, so the file was byte-identical to an un-branded one while the branded
// bytes sat behind a route nobody is linked to.
//
// This probe drives the REAL route: built server, real session, a real /api/buzzy/chat
// turn whose stand-in model calls render_document, then the document's own downloadUrl.
// It unzips what came back and reads word/styles.xml.
//
// usage: node scripts/probe-brand-export.mjs <origin>
//   (server needs AGENT_RELAY_DEV_MAIL=1 and BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl)
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import JSZip from "jszip";

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8260").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}

const COLORS = ["#a1b2c3", "#123abc"];
const HEADING_FONT = "Merriweather";
const BODY_FONT = "Georgia";

const DOC_ARGS = JSON.stringify({
  title: "Launch plan",
  sections: [{ heading: "What we are doing next", paragraphs: ["A paragraph of body text."] }],
});

// ── the stand-in model ──────────────────────────────────────────────────────
// First round: call render_document (what the live model does for a file ask).
// Second round (the tool result is in the messages): answer in prose.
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
    const messages = body.messages || [];
    // CR-64 (#742): tool results go back as role "tool" messages (the folded
    // person-role shape still arrives as "user" when a provider refuses the
    // tool role). Accept both — a result-only-user check loops render_document
    // to the round cap.
    const sawResult = messages.some(
      (m) =>
        m &&
        (m.role === "user" || m.role === "tool") &&
        /render_document succeeded/i.test(String(m.content || "")),
    );
    const lastUser = [...messages].reverse().find((m) => m && m.role === "user");
    const ask = String(typeof lastUser?.content === "string" ? lastUser.content : "").toLowerCase();
    const wantsDoc = /\b(docx|word file|document)\b/.test(ask);

    let message;
    if (wantsDoc && !sawResult) {
      message = {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "call_doc_1", type: "function", function: { name: "render_document", arguments: DOC_ARGS } },
        ],
      };
      console.log("[stand-in] -> render_document");
    } else {
      message = { role: "assistant", content: "Here is your launch plan — the file is above." };
      console.log("[stand-in] -> prose");
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "stand-in",
        object: "chat.completion",
        model: body.model || "stand-in",
        choices: [
          {
            index: 0,
            message,
            finish_reason: message.tool_calls ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      }),
    );
  });
});

const modelPort = await new Promise((resolve) =>
  model.listen(Number(process.env.STAND_IN_PORT || 8261), "127.0.0.1", () => resolve(model.address().port)),
);
console.log(`stand-in model on ${modelPort}`);

async function devSignIn() {
  const email = `probe-brand-${Date.now().toString(36)}@test.local`;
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

try {
  // 1. Save the kit exactly as the QA did on Profile.
  const saved = await fetch(`${ORIGIN}/api/buzzy/profile`, {
    method: "PUT",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ brand: { colors: COLORS, headingFont: HEADING_FONT, bodyFont: BODY_FONT } }),
  });
  const savedJson = await saved.json().catch(() => ({}));
  check("the brand kit saves", saved.ok && savedJson.ok !== false, JSON.stringify(savedJson).slice(0, 200));
  check(
    "the kit comes back as saved",
    JSON.stringify(savedJson.brand?.colors) === JSON.stringify(COLORS.map((c) => c.toLowerCase())),
    JSON.stringify(savedJson.brand || null),
  );

  // 2. A chat turn that makes a .docx — the route must hand back a download link.
  const chatRes = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: "Write me a short docx about our launch plan", attemptId: `probe-${Date.now().toString(36)}` }),
  });
  const chatJson = await chatRes.json().catch(() => ({}));
  const download = chatJson?.document?.downloadUrl;
  check("the chat hands over a document download link", !!download, JSON.stringify(chatJson).slice(0, 300));
  if (!download) throw new Error("no downloadUrl in the chat response");

  // 3. Download exactly what the person clicks, and read the Word styles.
  const fileRes = await fetch(`${ORIGIN}${download}`, { headers: { cookie, origin: ORIGIN } });
  check("the download answers 200 as a Word file", fileRes.ok && /word|officedocument/i.test(fileRes.headers.get("content-type") || ""),
    `${fileRes.status} ${fileRes.headers.get("content-type")}`);
  const bytes = new Uint8Array(await fileRes.arrayBuffer());
  const zip = await JSZip.loadAsync(bytes);
  const styles = (await zip.file("word/styles.xml")?.async("string")) || "";
  const has = (re) => re.test(styles);
  console.log(`\nstyles.xml (${styles.length} chars) carries: ` +
    `a1b2c3=${has(/a1b2c3/i)} 123abc=${has(/123abc/i)} ${HEADING_FONT}=${has(new RegExp(HEADING_FONT, "i"))} ${BODY_FONT}=${has(new RegExp(BODY_FONT, "i"))}\n`);
  check("the title colour is in the downloaded file", has(/a1b2c3/i));
  check("the heading colour is in the downloaded file", has(/123abc/i));
  check("the heading font is in the downloaded file", has(new RegExp(HEADING_FONT, "i")));
  check("the body font is in the downloaded file", has(new RegExp(BODY_FONT, "i")));
} catch (err) {
  check("the probe ran", false, err.message);
}

model.close();
console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("brand export: all checks passed");
process.exit(0);
