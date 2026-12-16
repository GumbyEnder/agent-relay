/**
 * Real video: a video you ask for is a video OF the thing, not an explainer.
 *
 * Owner, 2026-12-08: "I said make a video of a squirrel running up a tree, and it
 * just made an infographic explaining squirrels running up trees … I didn't
 * specify that I wanted an infographic." (docs/decisions/a-video-is-a-video.md)
 *
 * What this pins, with no database and no paid provider:
 *   - routing: a plain video request is a clip (clip.ts); the kit's explainers run
 *     only when an explanation, an infographic or a recipe is asked for by name;
 *   - the scene the model is given is the person's own words, without the request;
 *   - the prompt says what a clip is NOT (text cards, captions, a voice reading);
 *   - the request body for each API shape, snapped to what the model can make;
 *   - the key: never borrowed from a chat provider that is not the clip provider,
 *     and never sent to a host other than the provider's own;
 *   - every provider answer (queued, running, done, failed, expired, refused, out
 *     of credit, busy) as one of four states or a sentence a person can act on;
 *   - stored videos and songs answer byte ranges (Safari plays nothing without).
 *
 * Run: npx tsx scripts/test-real-video.ts
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { videoAsk, isVideoRequest, spokenLengthSeconds } from "../src/lib/buzzy/intent";
import { stripEmbedTags } from "../src/lib/buzzy/sanitizer";
import {
  clipBody,
  clipConfigured,
  clipBase,
  clipApi,
  clipPrompt,
  readClipAnswer,
  sameProvider,
  snapSeconds,
  pickAspect,
  startClip,
  readClip,
  fetchClip,
  resetClipCaps,
  providerIdOf,
  isClipJob,
} from "../src/lib/buzzy/clip";
import { mediaRange } from "../src/lib/buzzy/assetPolicy";

let failures = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${extra === undefined ? "" : ` — ${JSON.stringify(extra)}`}`);
  }
}
function clean() {
  for (const k of ["BZ_CLIP_KEY", "BZ_CLIP_BASE_URL", "BZ_CLIP_API", "BZ_CLIP_MODEL", "BZ_CLIP_SECONDS", "BZ_CLIP_RESOLUTION", "BZ_CLIP_AUDIO", "BZ_CHAT_BASE_URL", "BZ_CHAT_KEY"]) {
    delete process.env[k];
  }
  resetClipCaps();
}

// ── 1. Routing ─────────────────────────────────────────────────────────────
console.log("a video OF something is real video (the owner's squirrel, word for word):");
{
  const got = videoAsk("make a video of a squirrel running up a tree");
  ok("the owner's sentence is a clip", got?.recipe === "clip", got);
  ok("…of a squirrel running up a tree", got?.topic === "a squirrel running up a tree", got?.topic);
}
for (const [m, scene] of [
  ["Make me a short video of my dog surfing", "my dog surfing"],
  ["I want a video of waves crashing on rocks at sunset", "waves crashing on rocks at sunset"],
  ["can you make a clip of a cat jumping onto a table?", "a cat jumping onto a table"],
  ["make a video about squirrels", "squirrels"],
  ["make a funny video of my cat", "my cat, funny"],
  ["create a cartoon video of a dragon flying over a castle", "a dragon flying over a castle, cartoon"],
  // #784: the style word modifies the SUBJECT here, so it stays inline — the check is
  // that the app never strips it on the way to the prompt.
  ["Make a short video of a cartoon bee flying over a field of sunflowers", "a cartoon bee flying over a field of sunflowers"],
  ["video of a fox in the snow, please", "a fox in the snow"],
  ["a squirrel running up a tree — make it a video", "squirrel running up a tree"],
] as const) {
  const got = videoAsk(m);
  ok(`${JSON.stringify(m)} -> clip "${scene}"`, got?.recipe === "clip" && got.topic === scene, got);
}
console.log("shape, length and a starting picture:");
{
  const a = videoAsk("make a 10 second vertical video of a cat jumping");
  ok("vertical + 10 s", a?.aspect === "9:16" && a.seconds === 10 && a.topic === "a cat jumping", a);
  const b = videoAsk("make a video for TikTok of a latte being poured");
  ok("for TikTok is tall", b?.aspect === "9:16" && b.topic === "a latte being poured", b);
  const c = videoAsk("make a square video of a spinning top");
  ok("square", c?.aspect === "1:1", c);
  const d = videoAsk("make a widescreen clip of a city at night");
  ok("widescreen", d?.aspect === "16:9" && d.topic === "a city at night", d);
  const e = videoAsk("turn this picture into a video of it waving");
  ok("turn this picture into a video: starts from the picture", e?.recipe === "clip" && e.fromPicture === true && e.topic === "it waving", e);
  const f = videoAsk("make a video from this photo");
  ok("a video from this photo: no words of its own", f?.recipe === "clip" && f.fromPicture === true && f.topic === "", f);
  const g = videoAsk("make a video");
  ok("'make a video' alone: a clip with nothing to show yet (BeeZilla asks)", g?.recipe === "clip" && g.topic === "", g);
  const h = videoAsk("make a video of a wide river");
  ok("'a wide river' keeps its width (not a shape)", h?.topic === "a wide river" && h.aspect === undefined, h);
  // E2E (room 16624): "a 1-minute video" produced an 8-second clip with no notice
  // — minutes were never parsed. The parse must carry the ASKED length so the
  // pre-pass can compare it against the cap and say when it was cut.
  const i = videoAsk("make a 1-minute video of a sunset");
  ok("'a 1-minute video' asks for 60 s", i?.recipe === "clip" && i.seconds === 60 && i.topic === "a sunset", i);
  const j = videoAsk("make a 2-minute vertical clip of a storm rolling in");
  ok("'2-minute clip' asks for 120 s", j?.seconds === 120 && j.aspect === "9:16", j);
  ok("spokenLengthSeconds: '8s' is clip-only — the default rejects the bare form", spokenLengthSeconds("an 8s clip") === undefined);
  ok("spokenLengthSeconds: '8s' with bareS (the clip lane)", spokenLengthSeconds("an 8s clip", { bareS: true }) === 8);
  ok("spokenLengthSeconds: '3-minute'", spokenLengthSeconds("a 3-minute piece") === 180);
  ok("spokenLengthSeconds: 'three minute'", spokenLengthSeconds("a three minute track") === 180);
  ok("spokenLengthSeconds: '1.5 min'", spokenLengthSeconds("make it 1.5 min") === 90);
  ok("spokenLengthSeconds: '30 seconds'", spokenLengthSeconds("about 30 seconds") === 30);
  ok("spokenLengthSeconds: none said", spokenLengthSeconds("make me a lullaby") === undefined);
  ok("spokenLengthSeconds: 'a twenty step plan' is not a length", spokenLengthSeconds("a 20 step plan") === undefined);
  // buzzygrok's review of #788: a decade is not a duration. The music paths call
  // this with no `bareS`, so these must stay undefined — pin them.
  ok("spokenLengthSeconds: 'song about the 80s' is a decade, not 80 s", spokenLengthSeconds("song about the 80s") === undefined);
  ok("spokenLengthSeconds: 'a 90s hip hop beat' is a decade, not 90 s", spokenLengthSeconds("a 90s hip hop beat") === undefined);
  ok("spokenLengthSeconds: '80s synthwave' is a decade, not 80 s", spokenLengthSeconds("80s synthwave") === undefined);
  // An empty scene never starts a blank clip: the server's needs_words refusal
  // makes BeeZilla ask what it should show (server.ts, clip lane).
  const k = videoAsk("make a 3 minute video");
  ok("'make a 3 minute video': the length parses, the scene stays empty so BeeZilla asks", k?.recipe === "clip" && k.seconds === 180 && k.topic === "", k);
}
console.log("not a video, or no scene yet (DeepSeek's review):");
for (const m of ["A video of the crash went viral.", "Video of the concert was amazing"]) {
  ok(`${JSON.stringify(m)} describes, never orders`, !isVideoRequest(m), videoAsk(m));
}
for (const m of ["make a video for my mom's birthday", "I need to film a video for my class", "make a video from the beach photos"]) {
  const got = videoAsk(m);
  ok(`${JSON.stringify(m)}: a clip with no scene yet (BeeZilla asks what it shows)`, got?.recipe === "clip" && got.topic === "", got);
}
for (const [m, scene] of [
  ["make a video of my photo booth at the fair", "my photo booth at the fair"],
  ["make a video of the picture frame on my wall", "the picture frame on my wall"],
] as const) {
  const got = videoAsk(m);
  ok(`${JSON.stringify(m)}: a thing to film, not a picture to start from`, got?.topic === scene && got.fromPicture === false, got);
}
{
  const t = videoAsk("turn my drawing into a video");
  ok("turn my drawing into a video: from the picture", t?.fromPicture === true && t.topic === "", t);
}
console.log("an explainer only when one is asked for:");
for (const [m, recipe] of [
  ["make a video about how yeast works", "narrated-explainer"],
  ["make me a video explaining compound interest", "narrated-explainer"],
  ["make a narrated explainer about tides", "narrated-explainer"],
  ["make a tutorial video on tying a tie", "narrated-explainer"],
  ["explain photosynthesis on a chalkboard", "explain-on-a-chalkboard"],
  ["make me a paper-cut tips video about saving water", "ai-creator-tips-paper-cut"],
  ["make a chart race of streaming subscribers", "chart-race-from-your-numbers"],
] as const) {
  const got = videoAsk(m);
  ok(`${JSON.stringify(m)} -> ${recipe}`, got?.recipe === recipe, got);
}
console.log("still not an order:");
// CR-52: a bare infographic is the static artifact page now, not a video job —
// scripts/test-video-intent.ts pins the same sentence on its not-a-video list.
for (const m of ["how do I make a video of my cat?", "what is a good video camera?", "tell me how to edit a video in DaVinci", "make me a song about videos", "draw me a picture of a squirrel", "make me an infographic about the water cycle"]) {
  ok(JSON.stringify(m), !isVideoRequest(m), videoAsk(m));
}

// ── 2. The prompt ──────────────────────────────────────────────────────────
console.log("the prompt the video model gets:");
{
  const TAIL = "Natural movement and natural sound. No on-screen text, captions, titles, logos or voice-over.";
  const LEAD = "Style: cartoon — draw every frame as cartoon artwork. No photographic realism, no real-camera footage. ";

  // Pinned as ONE full string (review 16725): a piecemeal assertion cannot see the
  // order of the clauses, and the order is the whole point.
  const p = clipPrompt("a squirrel running up a tree");
  ok(
    "squirrel — words first, then filmed, then the tail, byte for byte",
    p === `a squirrel running up a tree. Realistic video footage, as if filmed with a real camera. ${TAIL}`,
    p,
  );
  ok("leads with the person's words when nothing is styled", p.startsWith("a squirrel running up a tree."), p);
  ok("no text, captions or voice-over (the owner's 'speak clearly')", p.includes("No on-screen text, captions, titles, logos or voice-over"), p);

  // #784: a named illustration style is an INSTRUCTION, and the person's words are not moved.
  const cartoon = clipPrompt("a dragon flying over a castle, cartoon");
  ok(
    "dragon — the style leads as an instruction, the words are untouched",
    cartoon === `${LEAD}a dragon flying over a castle, cartoon. ${TAIL}`,
    cartoon,
  );
  ok("a look they named is kept (no 'realistic')", !/Realistic/.test(cartoon), cartoon);

  const bee = videoAsk("Make a short video of a cartoon bee flying over a field of sunflowers");
  const beePrompt = clipPrompt(String(bee?.topic ?? ""));
  ok(
    "bee — the live failure (#784): a cartoon bee, described as a cartoon and not filmed",
    beePrompt === `${LEAD}a cartoon bee flying over a field of sunflowers. ${TAIL}`,
    beePrompt,
  );

  // The 3D / puppeted looks keep the older behaviour on purpose: drop the realistic
  // line, add nothing. "Draw every frame" is wrong for a rendered or stop-motion clip.
  for (const scene of ["a lego bee on a windowsill", "a claymation fox in the snow", "a 3d render of a chair", "a pixar-style robot"]) {
    const got = clipPrompt(scene);
    ok(`${JSON.stringify(scene)} — no drawn-artwork instruction, and no 'realistic' either`, !got.includes("Style:") && !/Realistic/.test(got) && got === `${scene}. ${TAIL}`, got);
  }

  const pic = clipPrompt("it waving", { fromPicture: true });
  ok(
    "from a picture: byte-identical (review 16725 — this return must not move)",
    pic === `Bring this picture to life: it waving. Keep the picture's own look, colours and subjects. ${TAIL}`,
    pic,
  );
  const picStyled = clipPrompt("a cartoon bee waving", { fromPicture: true });
  ok(
    "from a picture: the style lead does NOT apply to the picture path",
    picStyled === `Bring this picture to life: a cartoon bee waving. Keep the picture's own look, colours and subjects. ${TAIL}`,
    picStyled,
  );
  const bare = clipPrompt("", { fromPicture: true });
  ok("from a picture with no words: gentle natural movement", /gentle, natural movement/.test(bare), bare);
}

// ── 3. The request body ────────────────────────────────────────────────────
console.log("the request body, per API shape:");
clean();
{
  const veo = { durations: [4, 6, 8], aspects: ["16:9", "9:16"], resolutions: ["720p", "1080p"], firstFrame: true };
  const a = clipBody("openrouter", "google/veo-3.1-lite", { scene: "a squirrel running up a tree", seconds: 10 }, veo);
  ok("OpenRouter: model + prompt", a.body.model === "google/veo-3.1-lite" && String(a.body.prompt).startsWith("a squirrel"), a.body);
  ok("OpenRouter: 10 s snaps to the model's 8", a.body.duration === 8 && a.seconds === 8, a.body);
  ok("OpenRouter: wide by default, 720p, with sound", a.body.aspect_ratio === "16:9" && a.body.resolution === "720p" && a.body.generate_audio === true, a.body);
  ok("OpenRouter: no picture, no frame_images", !("frame_images" in a.body), a.body);
  const b = clipBody("openrouter", "google/veo-3.1-lite", { scene: "it waving", aspect: "1:1", firstFrame: "data:image/png;base64,AAAA" }, veo);
  ok("OpenRouter: square falls back to wide where the model has no square", b.body.aspect_ratio === "16:9", b.body);
  ok("OpenRouter: the picture is the FIRST frame", JSON.stringify(b.body.frame_images) === JSON.stringify([{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" }, frame_type: "first_frame" }]), b.body);
  ok("OpenRouter: default length is 8 s", clipBody("openrouter", "m", { scene: "x" }, veo).seconds === 8);
  process.env.BZ_CLIP_AUDIO = "0";
  ok("BZ_CLIP_AUDIO=0: silent", clipBody("openrouter", "m", { scene: "x" }, veo).body.generate_audio === false);
  delete process.env.BZ_CLIP_AUDIO;
  const c = clipBody("openai", "seedance-2.0", { scene: "a cat", aspect: "9:16", seconds: 6, firstFrame: "data:image/jpeg;base64,BBBB" }, { durations: [5, 8, 10], aspects: null, resolutions: null, firstFrame: true });
  ok("OpenAI shape: seconds is a string, snapped (6 → 5)", c.body.seconds === "5", c.body);
  ok("OpenAI shape: tall is 720x1280", c.body.size === "720x1280", c.body);
  ok("OpenAI shape: the picture is inputReference", c.body.inputReference === "data:image/jpeg;base64,BBBB", c.body);
  ok("snapSeconds: no list clamps 2..15", snapSeconds(40, null) === 15 && snapSeconds(1, null) === 2);
  ok("snapSeconds: ties go longer", snapSeconds(5, [4, 6, 8]) === 6);
  ok("pickAspect: a listed shape is kept", pickAspect("9:16", ["16:9", "9:16"]) === "9:16");
}

// ── 4. Configuration and the key ───────────────────────────────────────────
console.log("whose key, and where it may go:");
clean();
ok("no key: off", !clipConfigured());
process.env.BZ_CHAT_BASE_URL = "https://inference-api.nousresearch.com/v1";
process.env.BZ_CHAT_KEY = "nous-key";
ok("a Nous chat key is NOT borrowed for OpenRouter", !clipConfigured() && clipBase() === "https://openrouter.ai/api/v1");
process.env.BZ_CHAT_BASE_URL = "https://openrouter.ai/api/v1";
ok("an OpenRouter chat key IS (same place)", clipConfigured() && clipApi() === "openrouter");
process.env.BZ_CLIP_BASE_URL = "https://example-videos.test/v1";
ok("…but not once clips go somewhere else", !clipConfigured());
process.env.BZ_CLIP_KEY = "own-key";
ok("an own clip key: on, OpenAI shape for an unknown host", clipConfigured() && clipApi() === "openai");
process.env.BZ_CLIP_API = "openrouter";
ok("BZ_CLIP_API overrides the shape", clipApi() === "openrouter");
clean();
ok("sameProvider: the provider's own host", sameProvider("https://openrouter.ai/api/v1/videos/x/content", "https://openrouter.ai/api/v1"));
ok("sameProvider: a regional subdomain", sameProvider("https://us-east.openrouter.ai/api/v1/videos/x/content?index=0", "https://openrouter.ai/api/v1"));
ok("sameProvider: another host gets no key", !sameProvider("https://evil.example/steal", "https://openrouter.ai/api/v1"));
ok("sameProvider: a look-alike gets no key", !sameProvider("https://openrouter.ai.evil.example/x", "https://openrouter.ai/api/v1"));
ok("sameProvider: plain http to the internet gets no key", !sameProvider("http://openrouter.ai/x", "https://openrouter.ai/api/v1"));
ok("sameProvider: never a guessed two-label root (attacker.co.uk ≠ video.example.co.uk)", !sameProvider("https://attacker.co.uk/steal", "https://video.example.co.uk/api/v1"));
ok("sameProvider: a sibling host gets no key", !sameProvider("https://other.example.co.uk/x", "https://video.example.co.uk/api/v1"));
ok("sameProvider: another port gets no key", !sameProvider("https://openrouter.ai:8443/x", "https://openrouter.ai/api/v1"));
ok("job ids: clip- prefix, safe provider id", isClipJob("clip-abc_123") && providerIdOf("clip-abc_123") === "abc_123" && providerIdOf("clip-../x") === "" && !isClipJob("20261117-231007-7574c4"));

// ── 5. The provider's answers ──────────────────────────────────────────────
console.log("reading the provider's answers:");
{
  const base = "https://openrouter.ai/api/v1";
  ok("pending is queued", readClipAnswer({ status: "pending" }, "j1", "openrouter", base).state === "queued");
  ok("in_progress is running", readClipAnswer({ status: "in_progress" }, "j1", "openrouter", base).state === "running");
  const done = readClipAnswer({ status: "completed", unsigned_urls: ["https://eu.openrouter.ai/api/v1/videos/j1/content?index=0"] }, "j1", "openrouter", base);
  ok("completed: the provider's own file address, as given", done.state === "done" && done.contentUrl === "https://eu.openrouter.ai/api/v1/videos/j1/content?index=0", done);
  const odd = readClipAnswer({ status: "completed", unsigned_urls: ["https://evil.example/j1.mp4"] }, "j1", "openrouter", base);
  ok("completed with a foreign address: the documented content route instead", odd.contentUrl === `${base}/videos/j1/content`, odd);
  const openai = readClipAnswer({ status: "completed" }, "v9", "openai", "https://writingmate.ai/api/openai/v1");
  ok("OpenAI shape: /videos/<id>/content", openai.contentUrl === "https://writingmate.ai/api/openai/v1/videos/v9/content", openai);
  const failed = readClipAnswer({ status: "failed", error: "Generated video rejected by content moderation." }, "j1", "openrouter", base);
  ok("failed: the provider's reason, in a sentence", failed.state === "failed" && /content moderation/.test(String(failed.message)), failed);
  const expired = readClipAnswer({ status: "expired" }, "j1", "openrouter", base);
  ok("expired: ran out of time, nothing charged", expired.state === "failed" && /ran out of time/.test(String(expired.message)), expired);
}

// ── 6. Against a stand-in OpenRouter (the documented wire format) ───────────
console.log("against a stand-in OpenRouter:");
interface Seen { method: string; path: string; auth: string | undefined; body: Record<string, unknown> | null }
const seen: Seen[] = [];
let polls = 0;
let made = 0;
let started42 = false;
let mode: "ok" | "402" | "403" | "429" | "400" = "ok";
const VIDEO = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(4096, 7)]);
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    let body: Record<string, unknown> | null = null;
    try { body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null; } catch { body = null; }
    seen.push({ method: req.method || "", path: url.pathname + url.search, auth: req.headers.authorization, body });
    const send = (status: number, j: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
    if (url.pathname === "/api/v1/videos/models") {
      return send(200, { data: [{ id: "google/veo-3.1-lite", supported_durations: [4, 6, 8], supported_aspect_ratios: ["16:9", "9:16"], supported_resolutions: ["720p", "1080p"], supported_frame_images: ["first_frame", "last_frame"] }] });
    }
    if (req.method === "POST" && url.pathname === "/api/v1/videos") {
      if (mode === "402") return send(402, { error: { message: "Insufficient credits" } });
      if (mode === "403") return send(403, { error: { message: "Prompt flagged by moderation: violence. No credits were charged." } });
      if (mode === "429") return send(429, { error: { message: "Rate limited" } });
      if (mode === "400") return send(400, { error: { message: "duration 9 is not supported; use 4, 6, 8" } });
      // The first job walks pending → in_progress → completed; later ones finish at once; a
      // prompt that says GONE finishes with a file the provider no longer has.
      const id = !started42 ? "job_42" : /GONE/.test(String(body?.prompt || "")) ? `gone_${++made}` : `job_${++made}`;
      started42 = true;
      return send(202, { id, polling_url: `http://127.0.0.1:${port}/api/v1/videos/${id}`, status: "pending" });
    }
    const quick = /^\/api\/v1\/videos\/((?:job|gone)_\d+)(\/content)?$/.exec(url.pathname);
    if (req.method === "GET" && quick && quick[1] !== "job_42" && quick[1] !== "job_404") {
      if (!quick[2]) return send(200, { id: quick[1], status: "completed", unsigned_urls: [`http://127.0.0.1:${port}/api/v1/videos/${quick[1]}/content?index=0`] });
      if (quick[1].startsWith("gone_")) return send(410, { error: { message: "expired" } });
      res.writeHead(200, { "content-type": "video/mp4" });
      return res.end(VIDEO);
    }
    if (url.pathname === "/redirect-out") { res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" }); return res.end(); }
    if (url.pathname === "/redirect-in") { res.writeHead(302, { location: "/api/v1/videos/job_42/content?index=0" }); return res.end(); }
    if (req.method === "GET" && url.pathname === "/api/v1/videos/job_42") {
      polls += 1;
      if (polls === 1) return send(200, { id: "job_42", status: "pending" });
      if (polls === 2) return send(200, { id: "job_42", status: "in_progress" });
      return send(200, { id: "job_42", status: "completed", unsigned_urls: [`http://127.0.0.1:${port}/api/v1/videos/job_42/content?index=0`], usage: { cost: 0.4 } });
    }
    if (req.method === "GET" && url.pathname === "/api/v1/videos/job_404") return send(404, { error: { message: "not found" } });
    if (req.method === "GET" && url.pathname === "/api/v1/videos/job_42/content") {
      res.writeHead(200, { "content-type": "video/mp4" });
      return res.end(VIDEO);
    }
    send(404, { error: { message: "no route" } });
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as AddressInfo).port;
clean();
process.env.BZ_CLIP_BASE_URL = `http://127.0.0.1:${port}/api/v1`;
process.env.BZ_CLIP_KEY = "test-clip-key";
process.env.BZ_CLIP_API = "openrouter";
{
  const started = await startClip({ scene: "a squirrel running up a tree", seconds: 10 });
  ok("start: a job, BeeZilla's id is clip-<provider id>", started.ok && started.jobId === "clip-job_42" && started.providerId === "job_42", started);
  const post = seen.find((s) => s.method === "POST");
  ok("start: Bearer key in the header only", post?.auth === "Bearer test-clip-key" && !seen.some((s) => s.path.includes("test-clip-key")), post?.auth);
  ok("start: the model's own limits were read (10 → 8 s)", post?.body?.duration === 8 && post?.body?.model === "google/veo-3.1-lite", post?.body);
  ok("start: the scene leads the prompt", String(post?.body?.prompt).startsWith("a squirrel running up a tree."), post?.body?.prompt);
  const r1 = await readClip("job_42");
  const r2 = await readClip("job_42");
  const r3 = await readClip("job_42");
  ok("poll: queued → running → done", r1.ok && r1.state === "queued" && r2.ok && r2.state === "running" && r3.ok && r3.state === "done", [r1, r2, r3]);
  const got = r3.ok && r3.contentUrl ? await fetchClip(r3.contentUrl) : null;
  ok("download: the bytes, as a video", Boolean(got && got.ok && got.bytes.equals(VIDEO) && got.contentType === "video/mp4"), got && !got.ok ? got : undefined);
  const gone = await readClip("job_404");
  ok("a job the provider can't find (yet): a pause to wait out, not the end", !gone.ok && gone.code === "no_such_job" && gone.retryable === true, gone);
  const out = await fetchClip(`http://127.0.0.1:${port}/redirect-out`);
  ok("a redirect to somewhere else is never followed (nothing read back from an internal address)", !out.ok && out.code === "bad_url", out);
  const inside = await fetchClip(`http://127.0.0.1:${port}/redirect-in`);
  ok("a redirect within the provider is followed", inside.ok && inside.bytes.equals(VIDEO), inside.ok ? undefined : inside);
  const foreign = await fetchClip("https://evil.example/job_42.mp4");
  ok("a file somewhere else is never fetched with the key", !foreign.ok && foreign.code === "bad_url", foreign);
  const bad = await startClip({ scene: "x", firstFrame: "javascript:alert(1)" });
  ok("a first frame that is not a picture is refused before any request", !bad.ok && bad.code === "bad_picture", bad);
  const empty = await startClip({ scene: "  " });
  ok("no words and no picture: say what it should show", !empty.ok && empty.code === "no_words", empty);
}
for (const [m, code, words] of [
  ["402", "no_credit", /out of credit/],
  ["403", "refused", /flagged by moderation/],
  ["429", "busy", /busy/],
  ["400", "invalid_input", /duration 9 is not supported/],
] as const) {
  mode = m;
  const r = await startClip({ scene: "a squirrel running up a tree" });
  ok(`${m}: ${code}, said plainly`, !r.ok && r.code === code && words.test(r.error), r);
}
mode = "ok";

// ── 6b. With the database (PGlite in memory): the daily cap, the kept file, a lost file ──
console.log("the daily cap holds, the file is kept once, a made-but-lost video still counts:");
{
  delete process.env.DATABASE_URL;
  const v = await import("../src/lib/buzzy/video");
  const user = `probe-user-${Date.now().toString(36)}`;
  // Five at once against a cap of 2: the reservation lets exactly two through.
  const burst = await Promise.all([1, 2, 3, 4, 5].map((i) => v.createClipJob(user, { scene: `a cat number ${i}` }, 2)));
  const okCount = burst.filter((b) => b.ok).length;
  ok("five at once with a cap of 2: two start, three are refused (no race past the cap)", okCount === 2 && burst.filter((b) => !b.ok && b.code === "daily_limit").length === 3, burst.map((b) => (b.ok ? b.jobId : b.code)));
  ok("the refused ones gave their slots back", (await v.videoJobsToday(user)) === 2, await v.videoJobsToday(user));
  const first = burst.find((b) => b.ok) as { jobId: string };
  const seenBefore = seen.length;
  const p1 = await v.pollClipJob(user, first.jobId);
  ok("a finished video is kept in the Library", p1.over && p1.body.state === "done" && /^\/api\/buzzy\/assets\/\d+$/.test(String((p1.body.video as { url?: string })?.url)), p1.body);
  const asked = seen.length - seenBefore;
  const p2 = await v.pollClipJob(user, first.jobId);
  ok("asked again: the same kept file, and the provider is not asked again", (p2.body.video as { url?: string })?.url === (p1.body.video as { url?: string })?.url && seen.length - seenBefore === asked, { p2: p2.body, asked, after: seen.length - seenBefore });
  const someoneElse = await v.pollClipJob("someone-else", first.jobId);
  ok("another person's poll of it: no such job", someoneElse.status === 404, someoneElse.body);
  const user2 = `probe-user2-${Date.now().toString(36)}`;
  const lost = await v.createClipJob(user2, { scene: "GONE a fox" }, 5);
  const lp = lost.ok ? await v.pollClipJob(user2, lost.jobId) : null;
  ok("made but the file is gone: failed, and it says it was made (never 'nothing was charged')", Boolean(lp && lp.body.state === "failed" && /was made/.test(String(lp.body.message)) && !/Nothing was charged/.test(String(lp.body.message))), lp && lp.body);
  ok("…and it still counts toward the day (the provider charged for it)", (await v.videoJobsToday(user2)) === 1, await v.videoJobsToday(user2));
}

delete process.env.BZ_CLIP_KEY;
{
  const off = await startClip({ scene: "a squirrel" });
  ok("switched off: one sentence, no request sent", !off.ok && off.code === "not_configured" && /isn't switched on/.test(off.error), off);
}
server.close();

// ── 7. Byte ranges for stored videos and songs ─────────────────────────────
console.log("stored videos answer byte ranges:");
ok("no Range: the whole file, ranges offered", JSON.stringify(mediaRange("video/mp4", "", 1000)) === JSON.stringify({ media: true }));
ok("bytes=0-1 (Safari's first ask)", JSON.stringify(mediaRange("video/mp4", "bytes=0-1", 1000).part) === JSON.stringify({ start: 0, end: 1 }));
ok("bytes=500- to the end", JSON.stringify(mediaRange("video/webm", "bytes=500-", 1000).part) === JSON.stringify({ start: 500, end: 999 }));
ok("bytes=-100: the last 100", JSON.stringify(mediaRange("audio/mpeg", "bytes=-100", 1000).part) === JSON.stringify({ start: 900, end: 999 }));
ok("an end past the file is cut to the file", JSON.stringify(mediaRange("video/mp4", "bytes=990-5000", 1000).part) === JSON.stringify({ start: 990, end: 999 }));
ok("a start past the file: 416", mediaRange("video/mp4", "bytes=2000-", 1000).unsatisfiable === true);
ok("a picture ignores Range (whole file, as before)", JSON.stringify(mediaRange("image/png", "bytes=0-1", 1000)) === JSON.stringify({ media: false }));
ok("several ranges: the whole file", mediaRange("video/mp4", "bytes=0-1,5-9", 1000).part === undefined);

console.log("");
if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log("raw embed tags never reach the owner (room 16624):");
{
  const in0 = "Your track is ready.\n<audio src=\"/api/buzzy/assets/1.mp3\" controls></audio>\nEnjoy!";
  const out0 = stripEmbedTags(in0);
  ok("an <audio> tag is stripped, the words stay", !/audio/i.test(out0) && out0.includes("Your track is ready.") && out0.includes("Enjoy!"), out0);
  const out1 = stripEmbedTags("Here it comes: <video src=\"x.mp4\" controls></video> — done soon.");
  ok("a <video> tag is stripped", !/video/i.test(out1) && out1.includes("done soon"), out1);
  const plain = "A 3-minute piece with no tags at all.";
  ok("plain text is byte-identical", stripEmbedTags(plain) === plain);
}
console.log("all real-video tests passed");
process.exit(0);
