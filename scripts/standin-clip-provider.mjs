// A stand-in real-video maker for the built-server probes. No key, no network, no cost.
//
// It speaks OpenRouter's documented video API (docs: openrouter.ai/docs/api_reference/videos):
//   GET  /api/v1/videos/models        the model's limits (a Veo-like entry)
//   POST /api/v1/videos               202 { id, polling_url, status: "pending" }
//   GET  /api/v1/videos/<id>          pending → in_progress → completed { unsigned_urls }
//   GET  /api/v1/videos/<id>/content  the video file (STANDIN_CLIP_FILE)
// so BeeZilla's clip.ts runs exactly as it would against the real one.
//
// Point BeeZilla at it with:
//   BZ_CLIP_BASE_URL=http://127.0.0.1:<port>/api/v1 BZ_CLIP_KEY=standin BZ_CLIP_API=openrouter
//
// Every request is written to STANDIN_CLIP_LOG (one JSON line: method, path, the body with any
// picture cut to its first 40 characters, and whether a Bearer key came with it — never the
// key), so a probe can check what BeeZilla asked for: the scene in the prompt, a first frame.
//
// usage: STANDIN_CLIP_FILE=clip.webm node scripts/standin-clip-provider.mjs [--port 8247] [--polls 2]
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";

const num = (flag, env, fallback) => {
  const i = process.argv.indexOf(flag);
  if (i > 0 && process.argv[i + 1]) return Number(process.argv[i + 1]);
  return Number(process.env[env] || fallback);
};
const PORT = num("--port", "STANDIN_CLIP_PORT", 8247);
// How many polls a job stays unfinished (each poll moves it on one step).
const POLLS = num("--polls", "STANDIN_CLIP_POLLS", 2);
const FILE = process.env.STANDIN_CLIP_FILE || "";
const LOG = process.env.STANDIN_CLIP_LOG || "";
const TYPE = /\.webm$/i.test(FILE) ? "video/webm" : "video/mp4";

const jobs = new Map();
let next = 1;

function cut(v) {
  if (typeof v === "string") return v.startsWith("data:") ? v.slice(0, 40) + "…" : v;
  if (Array.isArray(v)) return v.map(cut);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)]));
  return v;
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    const keyed = /^Bearer \S+$/.test(String(req.headers.authorization || ""));
    if (LOG) appendFileSync(LOG, JSON.stringify({ at: Date.now(), method: req.method, path: url.pathname, keyed, body: cut(body) }) + "\n");
    const send = (status, j) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
    if (url.pathname === "/api/v1/videos/models") {
      return send(200, { data: [{
        id: "google/veo-3.1-lite", supported_durations: [4, 6, 8], supported_aspect_ratios: ["16:9", "9:16"],
        supported_resolutions: ["720p", "1080p"], supported_frame_images: ["first_frame", "last_frame"], generate_audio: true,
      }] });
    }
    if (!keyed) return send(401, { error: { message: "No key" } });
    if (req.method === "POST" && url.pathname === "/api/v1/videos") {
      if (!body || typeof body.prompt !== "string" || !body.model) return send(400, { error: { message: "prompt and model are required" } });
      const id = "standin_" + next++;
      jobs.set(id, { polls: 0 });
      return send(202, { id, polling_url: `http://127.0.0.1:${PORT}/api/v1/videos/${id}`, status: "pending" });
    }
    const m = /^\/api\/v1\/videos\/([A-Za-z0-9_]+)(\/content)?$/.exec(url.pathname);
    if (req.method === "GET" && m && jobs.has(m[1])) {
      const job = jobs.get(m[1]);
      if (m[2]) {
        if (job.polls <= POLLS) return send(404, { error: { message: "not completed" } });
        try {
          const bytes = readFileSync(FILE);
          res.writeHead(200, { "content-type": TYPE, "content-length": bytes.byteLength });
          return res.end(bytes);
        } catch {
          return send(500, { error: { message: "STANDIN_CLIP_FILE is not readable" } });
        }
      }
      job.polls += 1;
      if (job.polls === 1) return send(200, { id: m[1], status: "pending" });
      if (job.polls <= POLLS) return send(200, { id: m[1], status: "in_progress" });
      return send(200, { id: m[1], status: "completed", unsigned_urls: [`http://127.0.0.1:${PORT}/api/v1/videos/${m[1]}/content?index=0`], usage: { cost: 0 } });
    }
    send(404, { error: { message: "no such route or job" } });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`stand-in video maker on http://127.0.0.1:${PORT}/api/v1`));
