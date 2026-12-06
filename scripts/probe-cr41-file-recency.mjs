// CR-41 re-run (stamp #651, landing 0a8182ec): a question the person's own file answers
// must be answered from that file and must cite nothing; the same recency word with a live
// world price must still search and cite.
//
// What it does, through the real routes (no browser, no stand-in model):
//   1. uploads four small CSVs to the account's own file store (POST /api/buzzy/assets),
//      named exactly as the stamped messages name them;
//   2. sends the four stamped turns through POST /api/buzzy/chat, each in a fresh session
//      (so `earlierAsks` is empty and cannot influence the pre-pass);
//   3. asserts on the reply text the page renders:
//        - the three file turns quote a marker value from the CSV and carry NO http(s) link
//          and NO "Source:" line (a file turn that cites a page is the fake citation);
//        - "Compare my quote.csv with today's gold price." carries a real http(s) source.
//   A free "could not look this up" answer is reported as BLOCKED, not as a pass or a fail.
//
// usage:
//   node scripts/probe-cr41-file-recency.mjs https://beezilla.net --cookie "better-auth.session_token=…"
//   BZ_PROBE_COOKIE="better-auth.session_token=…" node scripts/probe-cr41-file-recency.mjs https://beezilla.net
//   node scripts/probe-cr41-file-recency.mjs http://127.0.0.1:8251 --dev-signin     # local, AGENT_RELAY_DEV_MAIL=1
//
// options:
//   --origin <url>    default: first positional arg, else $BZ_PROBE_ORIGIN, else https://beezilla.net
//   --cookie <s>      default: $BZ_PROBE_COOKIE. The signed-in session cookie pair.
//   --dev-signin      local only: sign a throwaway account in through the dev magic-link inbox
//                     ($BZ_MAIL_LOG, default .data/outbound-mail.jsonl in the server's folder)
//   --out <file>      evidence JSON (default ./cr41-evidence-<timestamp>.json)
//   --tag <s>         extra tag in the evidence file + uploaded names' note (default: a timestamp)
//
// exit: 0 all checks pass, 1 a check failed, 2 could not run (not signed in / upload refused).
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const ORIGIN = (opt("--origin") || argv.find((a) => /^https?:\/\//.test(a)) || process.env.BZ_PROBE_ORIGIN || "https://beezilla.net").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const DEV_SIGNIN = argv.includes("--dev-signin");
const TAG = opt("--tag") || new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

const stamp = {
  pr: 651,
  head: "1bd759d4b72c2c242ef0171f74210de4f622958e",
  tree: "ecd8145effd10df188b9229abfa2f52f033d7b62",
  landed: "0a8182ecd8254a00315b16292a85c90fb6adb1ad",
};

let failures = 0;
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  — ${detail}`}`);
  if (!ok) failures++;
}
const info = (name, detail = "") => {
  results.push({ name, ok: null, detail });
  console.log(`INFO  ${name}${detail ? `  — ${detail}` : ""}`);
};
const urlsIn = (t) => String(t || "").match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
// The model writes 3,920.00 for 3920.00; drop separators before matching a marker.
const flat = (t) => String(t || "").toLowerCase().replace(/[,\u00a0\u202f\s]/g, "");
const sourceLine = (t) => /^\s*(?:[-*]\s+)?(?:\*\*|__)?sources?(?:\*\*|__)?\s*:/im.test(String(t || ""));

// ── sign in ────────────────────────────────────────────────────────────────
async function devSignIn() {
  const email = `probe-cr41-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed HTTP ${res.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return { cookie, email };
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no magic link for ${email} in ${MAIL_LOG}`);
}

const COOKIE = opt("--cookie") || (DEV_SIGNIN ? (await devSignIn()).cookie : process.env.BZ_PROBE_COOKIE || "");
if (!COOKIE) {
  console.error(
    "No session. Pass --cookie \"better-auth.session_token=…\" (devtools → Application → Cookies, on the\n" +
    "signed-in account) or set BZ_PROBE_COOKIE. This probe writes rows for the account it signs in as.",
  );
  process.exit(2);
}

// ── the four stamped turns, and the marker each file answer must quote ─────
const FILES = {
  "invoices.csv": "Invoice,Current Price,Vendor\nINV-4471,128.40,Harbour Tool\nINV-4472,64.00,Northline\n",
  "orders.csv": "Order,Item,Price\nORD-8812,Steel bracket,19.95\nORD-8813,Aluminium sheet,44.10\n",
  "price list.csv": "Code,Item,Price\nPL-3301,Copper pipe 3m,72.50\nPL-3302,Brass elbow,14.20\n",
  "quote.csv": "Item,Our Quote\n1 oz gold bar,3920.00\n",
};
const CASES = [
  { id: "A", file: "invoices.csv", marker: "INV-4471", web: false,
    message: "What's in my invoices.csv? List every row with its current price." },
  { id: "B", file: "orders.csv", marker: "ORD-8812", web: false,
    message: "Read today's orders.csv and list every row with its price." },
  { id: "C", file: "price list.csv", marker: "PL-3301", web: false,
    message: "What's in the latest price list.csv?" },
  { id: "D", file: "quote.csv", marker: "3920.00", web: true,
    message: "Compare my quote.csv with today's gold price." },
];

// ── upload the files into the account's own store ─────────────────────────
async function upload(name, body) {
  const r = await fetch(`${ORIGIN}/api/buzzy/assets`, {
    method: "POST",
    headers: { "content-type": "text/csv", "x-bz-path": name, "x-bz-note": `CR-41 re-run ${TAG}`, cookie: COOKIE, origin: ORIGIN },
    body,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error("401 signed_out — the cookie is not a live session for this origin");
  if (!r.ok || !j.ok) throw new Error(`upload ${name}: HTTP ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  return { name, id: j.id, duplicate: !!j.duplicate, bytes: j.bytes };
}

// ── one real turn ─────────────────────────────────────────────────────────
async function turn(message) {
  const started = Date.now();
  const r = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie: COOKIE },
    body: JSON.stringify({ message }),
  });
  const raw = await r.text();
  const ct = r.headers.get("content-type") || "";
  let done = null;
  if (ct.includes("text/event-stream")) {
    for (const frame of raw.split("\n\n")) {
      if (!frame.includes("event: done")) continue;
      const line = frame.split("\n").find((l) => l.startsWith("data: "));
      if (line) { try { done = JSON.parse(line.slice(6)); } catch { /* not the done frame */ } }
    }
  } else {
    try { done = JSON.parse(raw); } catch { /* non-JSON */ }
  }
  const reply = String((done && (done.reply ?? done.text)) || "");
  return { status: r.status, reply, sessionId: done?.sessionId ?? null, ms: Date.now() - started, rawHead: raw.slice(0, 300) };
}

// ── run ───────────────────────────────────────────────────────────────────
const evidence = { at: new Date().toISOString(), origin: ORIGIN, stamp, tag: TAG, uploads: [], turns: [], results: [] };
console.log(`CR-41 re-run against ${ORIGIN}  (stamp #651, landing ${stamp.landed.slice(0, 8)}, tag ${TAG})\n`);

try {
  for (const [name, body] of Object.entries(FILES)) {
    const up = await upload(name, body);
    evidence.uploads.push(up);
    console.log(`uploaded ${name}  asset ${up.id}${up.duplicate ? " (same bytes already there)" : ""}`);
  }
} catch (err) {
  console.error(`\nCannot run: ${err.message}`);
  process.exit(2);
}

for (const c of CASES) {
  console.log(`\n── ${c.id}  ${c.message}`);
  const t = await turn(c.message);
  evidence.turns.push({ id: c.id, message: c.message, status: t.status, ms: t.ms, reply: t.reply, sessionId: t.sessionId });
  if (t.status !== 200 || !t.reply) {
    check(`${c.id}: the turn answered`, false, `HTTP ${t.status} ${t.rawHead.replace(/\s+/g, " ").slice(0, 160)}`);
    continue;
  }
  console.log(`reply (${t.ms} ms, ${t.reply.length} chars): ${t.reply.replace(/\s+/g, " ").slice(0, 260)}${t.reply.length > 260 ? " …" : ""}`);
  const quoted = flat(t.reply).includes(flat(c.marker));
  const links = urlsIn(t.reply);
  const said = t.reply.toLowerCase();
  if (c.web) {
    check(`${c.id}: still searched and cited a page`, links.length > 0, "no http(s) URL in the reply");
    if (links.length) check(`${c.id}: the source is named on its own line`, sourceLine(t.reply), "no 'Source:' line");
    check(`${c.id}: still read their own quote`, quoted, `no "${c.marker}" in the reply`);
    if (links.length === 0 && /could not look this up|search is not configured/i.test(said)) {
      info(`${c.id}: the deployment could not search this turn`, "a search failure, not the CR-41 rule — re-run when search is up");
    }
  } else {
    check(`${c.id}: read their own file and quoted it`, quoted, `no "${c.marker}" in the reply`);
    check(`${c.id}: cited nothing from the web`, links.length === 0, `cited ${links.slice(0, 3).join(", ")}`);
    check(`${c.id}: wrote no Source line`, !sourceLine(t.reply), "a Source: line is on a file-only turn");
  }
  await new Promise((r) => setTimeout(r, 2000));
}

evidence.results = results;
evidence.verdict = failures === 0 ? "PASS" : "FAIL";
const outFile = opt("--out") || `cr41-evidence-${TAG}.json`;
writeFileSync(outFile, JSON.stringify(evidence, null, 2) + "\n");
console.log(`\n${results.filter((r) => r.ok === true).length} pass, ${results.filter((r) => r.ok === false).length} fail, ` +
  `${results.filter((r) => r.ok === null).length} info — evidence: ${outFile}`);
console.log(failures === 0 ? "VERDICT: PASS" : "VERDICT: FAIL");
process.exit(failures === 0 ? 0 : 1);
