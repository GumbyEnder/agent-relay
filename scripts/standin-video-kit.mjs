// Stand-ins for the two outside services a video turn and the feedback microphone call,
// for scripts/probe-video-wait.mjs and scripts/probe-feedback-panel.mjs on a local build:
//
//   a chat model   (OpenAI-style POST /v1/chat/completions): a fixed transcript for a clip
//                  with input_audio, "On it." for anything else (streamed when asked);
//   the video kit  (POST /jobs, GET /jobs/<id>, GET /jobs/<id>/files/<name>, X-Kit-Token
//                  "test-kit-token") on a compressed timeline that walks every state the
//                  wait card must show:
//                    0-16 s queued · 16-30 s running · 30-38 s answers 503 (a hiccup)
//                    38-95 s running, attempt 2 (past its 1-minute estimate) · then done.
//
// Every request is appended to <dir>/standins.jsonl (the probes read it).
//
//   node scripts/standin-video-kit.mjs <dir> <modelPort> <kitPort>
// then start the server with
//   BZ_VIDEO_BASE=http://127.0.0.1:<kitPort> BZ_VIDEO_KIT_TOKEN=test-kit-token
//   BZ_CHAT_BASE_URL=http://127.0.0.1:<modelPort>/v1 BZ_CHAT_KEY=stand-in BZ_CHAT_MODEL=stand-in
//   BZ_EXTRACT_MODEL=stand-in BZ_FEEDBACK_PEPPER=<anything>
import { createServer } from "node:http";
import { appendFileSync, mkdirSync } from "node:fs";

const [dir = ".data/standins", modelPort = "4791", kitPort = "4792"] = process.argv.slice(2);
mkdirSync(dir, { recursive: true });
const log = (o) => appendFileSync(`${dir}/standins.jsonl`, JSON.stringify({ at: Date.now(), ...o }) + "\n");
const read = (req) => new Promise((r) => { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => r(raw)); });
const TRANSCRIPT = "The board page froze when I dragged a picture.";

createServer(async (req, res) => {
  const raw = await read(req);
  let j = {};
  try { j = JSON.parse(raw); } catch { j = {}; }
  const audio = JSON.stringify(j.messages || []).includes("input_audio");
  log({ svc: "model", path: req.url, audio, stream: !!j.stream });
  const say = audio ? TRANSCRIPT : "On it.";
  if (j.stream) {
    const base = { id: "stand-in", object: "chat.completion.chunk", model: "stand-in" };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: " + JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: say }, finish_reason: null }] }) + "\n\n");
    res.write("data: " + JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\n");
    res.end("data: [DONE]\n\n");
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    id: "stand-in", object: "chat.completion", model: "stand-in",
    choices: [{ index: 0, message: { role: "assistant", content: say }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }));
}).listen(Number(modelPort), "127.0.0.1");

const jobs = new Map();
let made = 0;
createServer(async (req, res) => {
  const raw = await read(req);
  const url = new URL(req.url || "/", "http://stand-in");
  const send = (code, payload, type = "application/json") => {
    res.writeHead(code, { "content-type": type });
    res.end(type === "application/json" ? JSON.stringify(payload) : payload);
  };
  if (req.headers["x-kit-token"] !== "test-kit-token") return send(401, { error: "unauthorized" });
  if (req.method === "POST" && url.pathname === "/jobs") {
    const id = `job_${++made}_${Date.now().toString(36)}`;
    jobs.set(id, Date.now());
    let kind = "";
    try { kind = JSON.parse(raw || "{}").kind || ""; } catch { kind = ""; }
    log({ svc: "kit", op: "create", id, kind });
    return send(202, { job_id: id, state: "queued", eta_minutes: 1 });
  }
  const m = url.pathname.match(/^\/jobs\/([^/]+)(?:\/files\/([^/]+))?$/);
  if (!m || !jobs.has(m[1])) return send(404, { error: "no such job" });
  const t = (Date.now() - jobs.get(m[1])) / 1000;
  if (m[2]) {
    log({ svc: "kit", op: "file", id: m[1], name: m[2] });
    // Any bytes do: the probe checks that the video lands, not that it plays.
    if (m[2].endsWith(".mp4")) return send(200, Buffer.from("stand-in mp4 " + m[1]), "video/mp4");
    if (m[2].endsWith(".png")) return send(200, Buffer.from("stand-in png " + m[1]), "image/png");
    return send(200, "Bees in 45 seconds. #bees", "text/plain");
  }
  let out;
  if (t < 16) out = { state: "queued", attempt: 1 };
  else if (t < 30) out = { state: "running", attempt: 1 };
  else if (t < 38) {
    log({ svc: "kit", op: "status", id: m[1], t: Math.round(t), hiccup: true });
    return send(503, { error: "busy", message: "We're busy right now." });
  } else if (t < 95) out = { state: "running", attempt: 2 };
  else out = { state: "done", attempt: 2, seconds: 95, charge: true, files: { video: "bees.mp4", thumbnail: "bees.png", post: "bees.post.txt" } };
  log({ svc: "kit", op: "status", id: m[1], t: Math.round(t), state: out.state });
  return send(200, { job_id: m[1], message: null, cause: null, ...out });
}).listen(Number(kitPort), "127.0.0.1");

console.log(`stand-in model on ${modelPort}, stand-in video kit on ${kitPort}, log ${dir}/standins.jsonl`);
