/**
 * Real video: footage of what the person describes, made by a text-to-video (or
 * picture-to-video) model. NOT the explainer kit in video.ts.
 *
 * Owner, 2026-12-08 (word for word in docs/decisions/a-video-is-a-video.md):
 *   "whenever I ask for a video, it makes like a full infographic, and I didn't give
 *    it that skill … I said make a video of a squirrel running up a tree, and it just
 *    made an infographic explaining squirrels running up trees."
 *
 * Before this file, every "make a video of …" went to the kit's narrated explainer
 * (intent.ts used it as the default). Now a plain video request is a clip of the
 * thing itself; the kit's explainers run only when the person asks for one by
 * name ("explain …", "infographic", "chalkboard", "chart race", …).
 *
 * The provider is any OpenRouter-style video API (POST /videos → poll → download):
 * OpenRouter itself by default, which serves Veo, Kling, Seedance, Wan and more
 * behind one key. An OpenAI-style /videos API (`BZ_CLIP_API=openai`) works too.
 * The rules video.ts keeps for the kit hold here as well:
 *
 *  1. The key never leaves the server, and is only ever sent to the provider's own
 *     host (a URL the provider hands back for another host gets no key).
 *  2. A provider job id proves nothing: `buzzy_video_jobs` says who started it.
 *  3. The person's words go to the provider and nowhere else: never to a log line
 *     or to Postgres (the job row keeps sha256 of the words, as for the kit).
 *
 * Environment (all optional except a key):
 *   BZ_CLIP_KEY        the provider key. Unset: BZ_CHAT_KEY is used when the chat
 *                      itself runs on OpenRouter; otherwise clips are off.
 *   BZ_CLIP_BASE_URL   default https://openrouter.ai/api/v1
 *   BZ_CLIP_API        openrouter | openai (default: openrouter for openrouter.ai)
 *   BZ_CLIP_MODEL      default google/veo-3.1-lite (real footage with sound, first
 *                      and last frame, about $0.05 a second at 720p in Dec 2026)
 *   BZ_CLIP_SECONDS    default 8
 *   BZ_CLIP_RESOLUTION default 720p
 *   BZ_CLIP_AUDIO      default on ("0" turns sound off)
 */
const env = (k: string) => (process.env[k] ?? "").trim();

const OPENROUTER = "https://openrouter.ai/api/v1";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function chatBase(): string {
  return env("BZ_CHAT_BASE_URL").replace(/\/+$/, "");
}

function chatIsOpenRouter(): boolean {
  return /(^|\.)openrouter\.ai$/.test(hostOf(chatBase()));
}

/** Where clips are made. Read on every call, so a test (or ops) can change it. */
export function clipBase(): string {
  const set = env("BZ_CLIP_BASE_URL").replace(/\/+$/, "");
  if (set) return set;
  return chatIsOpenRouter() ? chatBase() : OPENROUTER;
}

function clipKey(): string {
  const own = env("BZ_CLIP_KEY");
  if (own) return own;
  // The chat key is only borrowed when it is a key for the very place clips are
  // made: a Nous or local chat key must never be sent to OpenRouter.
  if (!env("BZ_CLIP_BASE_URL") && chatIsOpenRouter()) return env("BZ_CHAT_KEY");
  return "";
}

export function clipConfigured(): boolean {
  return Boolean(clipKey() && clipBase());
}

export function clipModel(): string {
  return env("BZ_CLIP_MODEL") || "google/veo-3.1-lite";
}

export type ClipApi = "openrouter" | "openai";

export function clipApi(): ClipApi {
  const set = env("BZ_CLIP_API").toLowerCase();
  if (set === "openrouter" || set === "openai") return set;
  return /(^|\.)openrouter\.ai$/.test(hostOf(clipBase())) ? "openrouter" : "openai";
}

export type ClipAspect = "16:9" | "9:16" | "1:1";

/** What the person asked for, before the provider's own limits are applied. */
export interface ClipAsk {
  /** What the video shows, in the person's words ("a squirrel running up a tree"). */
  scene: string;
  aspect?: ClipAspect;
  seconds?: number;
  /** The first frame: a picture as a data: URL (a Library picture, read server-side). */
  firstFrame?: string;
  /** False: no sound of its own (a book has its own voices and music). */
  audio?: boolean;
}

export interface ClipStarted {
  ok: true;
  /** BeeZilla's id for the job: "clip-" + the provider's id. */
  jobId: string;
  providerId: string;
  state: "queued" | "running";
  /** A rough wait, for the progress line; the provider's own state is authoritative. */
  etaMinutes: number;
  model: string;
  seconds: number;
  aspect: ClipAspect;
}

export interface ClipFailure {
  ok: false;
  code: string;
  error: string;
  retryable?: boolean;
  /** The order went out and may have been taken, although no job came back (startClip): asking again could pay twice. */
  sent?: boolean;
}

export interface ClipRead {
  ok: true;
  state: "queued" | "running" | "done" | "failed";
  message?: string;
  /** Where the finished file is (OpenRouter's `unsigned_urls[0]`, or the content route). */
  contentUrl?: string;
}

/** BeeZilla's job ids for clips start with this; the kit's never do. */
export const CLIP_PREFIX = "clip-";

export function isClipJob(jobId: string): boolean {
  return jobId.startsWith(CLIP_PREFIX);
}

/** A provider id that is safe in a URL path and a database key. */
const PROVIDER_ID = /^[A-Za-z0-9._:-]{1,160}$/;

export function providerIdOf(jobId: string): string {
  const id = jobId.slice(CLIP_PREFIX.length);
  return PROVIDER_ID.test(id) ? id : "";
}

// ── What the person asked for, in the provider's terms ─────────────────────

/** Words that ask for a look other than real camera footage. */
const DRAWN_LOOK =
  /\b(cartoon|anime|animated|animation|pixar|disney|3d render|cgi|clay(?:mation)?|stop[-\s]?motion|drawing|drawn|sketch|illustrat\w*|water ?colou?r|oil painting|painting|painted|pixel art|lego|comic|manga|low[-\s]?poly|vector|paper[-\s]?cut)\b/i;

/**
 * Looks that have to be DRAWN, not merely "not photographic" (review 16725).
 *
 * A named illustration style used to be kept and then never enforced: "cartoon" sat
 * inside the sentence as one adjective, the realistic line was correctly dropped, and
 * the provider still filmed the bee. A style the person named is an instruction, so
 * it is stated as one before their words — which are not reordered.
 *
 * Deliberately NOT here: the 3D and puppeted looks (cgi, 3d render, pixar, disney,
 * lego, claymation, stop-motion). Those are rendered or shot frame by frame, and
 * "draw every frame" would be wrong for them; they keep the older behaviour — the
 * realistic line is dropped and nothing is added.
 */
const ILLUSTRATED_LOOK =
  /\b(oil painting|water ?colou?r|pixel art|paper[-\s]?cut|illustrat\w*|cartoon|anime|animated|animation|drawing|drawn|sketch|painting|painted|comic|manga|low[-\s]?poly|vector)\b/i;

/**
 * The prompt the model is given. The person's own words lead; one line after them
 * says what a clip is NOT, because the failures the owner saw were exactly those:
 * text cards and a voice reading lines ("it also had speak clearly"). A look the
 * person named (cartoon, watercolour …) is kept; otherwise it is filmed footage.
 * An illustration style also LEADS, as an instruction (#784).
 */
export function clipPrompt(scene: string, opts?: { fromPicture?: boolean }): string {
  const words = String(scene || "").replace(/\s+/g, " ").trim().slice(0, 1500);
  const look = DRAWN_LOOK.test(words) ? "" : "Realistic video footage, as if filmed with a real camera. ";
  const tail = "Natural movement and natural sound. No on-screen text, captions, titles, logos or voice-over.";
  if (opts?.fromPicture) {
    const what = words || "gentle, natural movement in the scene";
    return `Bring this picture to life: ${what}. Keep the picture's own look, colours and subjects. ${tail}`;
  }
  const drawn = words.match(ILLUSTRATED_LOOK);
  const lead = drawn
    ? `Style: ${drawn[0].toLowerCase()} — draw every frame as ${drawn[0].toLowerCase()} artwork. No photographic realism, no real-camera footage. `
    : "";
  return `${lead}${words.replace(/[.!?]+$/, "")}. ${look}${tail}`;
}

/** What a model can do. OpenRouter lists it; for other providers a few known names. */
export interface ClipCaps {
  durations: number[] | null;
  aspects: string[] | null;
  resolutions: string[] | null;
  firstFrame: boolean;
}

function knownCaps(model: string): ClipCaps {
  const m = model.toLowerCase();
  if (/veo/.test(m)) return { durations: [4, 6, 8], aspects: ["16:9", "9:16"], resolutions: ["720p", "1080p"], firstFrame: true };
  if (/seedance|kling-3|pixverse/.test(m)) return { durations: [5, 8, 10], aspects: null, resolutions: null, firstFrame: true };
  if (/kling/.test(m)) return { durations: [5, 10], aspects: null, resolutions: null, firstFrame: true };
  return { durations: null, aspects: null, resolutions: null, firstFrame: true };
}

let capsCache: { at: number; base: string; models: Record<string, ClipCaps> } | null = null;

/** Exported for the tests: forget what the provider said about its models. */
export function resetClipCaps(): void {
  capsCache = null;
}

/** The model's limits, from OpenRouter's public model list (kept an hour). */
export async function clipCaps(model = clipModel()): Promise<ClipCaps> {
  const fallback = knownCaps(model);
  if (clipApi() !== "openrouter") return fallback;
  const base = clipBase();
  if (capsCache && capsCache.base === base && Date.now() - capsCache.at < 3_600_000) {
    return capsCache.models[model] ?? fallback;
  }
  try {
    const res = await fetch(`${base}/videos/models`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return fallback;
    const j = (await res.json()) as { data?: Array<Record<string, unknown>> };
    const models: Record<string, ClipCaps> = {};
    for (const row of j.data ?? []) {
      const id = String(row.id ?? "");
      if (!id) continue;
      const nums = (v: unknown) =>
        Array.isArray(v) ? (v as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n > 0) : null;
      const strs = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(String) : null);
      const frames = strs(row.supported_frame_images);
      models[id] = {
        durations: nums(row.supported_durations),
        aspects: strs(row.supported_aspect_ratios),
        resolutions: strs(row.supported_resolutions),
        firstFrame: frames ? frames.includes("first_frame") : true,
      };
    }
    capsCache = { at: Date.now(), base, models };
    return models[model] ?? fallback;
  } catch {
    return fallback;
  }
}

/** The nearest length the model makes (ties go to the longer one). */
export function snapSeconds(want: number, allowed: number[] | null): number {
  const n = Number.isFinite(want) && want > 0 ? want : 8;
  if (!allowed || !allowed.length) return Math.max(2, Math.min(15, Math.round(n)));
  return [...allowed].sort((a, b) => Math.abs(a - n) - Math.abs(b - n) || b - a)[0]!;
}

/** The shape asked for, or the nearest one the model has (wide when in doubt). */
export function pickAspect(want: ClipAspect | undefined, allowed: string[] | null): ClipAspect {
  const w = want ?? "16:9";
  if (!allowed || !allowed.length || allowed.includes(w)) return w;
  if (w === "1:1") return allowed.includes("16:9") ? "16:9" : (allowed[0] as ClipAspect);
  return allowed.includes("16:9") ? "16:9" : (allowed[0] as ClipAspect);
}

/** The request body, built in one place for each API shape. Pure (tested). */
export function clipBody(
  api: ClipApi,
  model: string,
  ask: ClipAsk,
  caps: ClipCaps,
): { body: Record<string, unknown>; seconds: number; aspect: ClipAspect } {
  const seconds = snapSeconds(Number(ask.seconds ?? (Number(env("BZ_CLIP_SECONDS")) || 8)), caps.durations);
  const aspect = pickAspect(ask.aspect, caps.aspects);
  const prompt = clipPrompt(ask.scene, { fromPicture: Boolean(ask.firstFrame) });
  const audio = ask.audio !== false && env("BZ_CLIP_AUDIO") !== "0";
  if (api === "openrouter") {
    const body: Record<string, unknown> = { model, prompt, duration: seconds, aspect_ratio: aspect, generate_audio: audio };
    const res = env("BZ_CLIP_RESOLUTION") || "720p";
    if (!caps.resolutions || caps.resolutions.includes(res)) body.resolution = res;
    if (ask.firstFrame) {
      body.frame_images = [{ type: "image_url", image_url: { url: ask.firstFrame }, frame_type: "first_frame" }];
    }
    return { body, seconds, aspect };
  }
  // OpenAI-style /videos (Writing Mate and others): `seconds` is a string and the
  // shape is a size; there is no square.
  const size = aspect === "9:16" ? "720x1280" : "1280x720";
  const body: Record<string, unknown> = { model, prompt, seconds: String(seconds), size };
  if (ask.firstFrame) body.inputReference = ask.firstFrame;
  if (!audio) body.audioEnabled = false;
  return { body, seconds, aspect: aspect === "9:16" ? "9:16" : "16:9" };
}

// ── The provider's HTTP surface ────────────────────────────────────────────

function authHeaders(json: boolean): Record<string, string> {
  const h: Record<string, string> = { authorization: `Bearer ${clipKey()}` };
  if (json) h["content-type"] = "application/json";
  return h;
}

/**
 * The key only goes to the provider's own host, or a host under it ("eu.openrouter.ai" for
 * "openrouter.ai"), on the same port, over https (plain http only on this machine, for tests).
 * Never a guessed "root" of the base host: "attacker.co.uk" is not under "video.example.co.uk".
 */
export function sameProvider(url: string, base = clipBase()): boolean {
  let u: URL;
  let b: URL;
  try {
    u = new URL(url);
    b = new URL(base);
  } catch {
    return false;
  }
  const uh = u.hostname.toLowerCase();
  const bh = b.hostname.toLowerCase();
  if (!uh || !bh) return false;
  const local = /^(127\.0\.0\.1|localhost)$/.test(uh);
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return false;
  if (u.port !== b.port) return false;
  return uh === bh || uh.endsWith("." + bh);
}

/** A sentence for the person; the provider's own words stay out of logs. */
function explain(status: number, text: string): ClipFailure {
  let said = "";
  try {
    const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    said = typeof j.error === "string" ? j.error : j.error?.message || j.message || "";
  } catch {
    said = "";
  }
  said = String(said).replace(/\s+/g, " ").trim().slice(0, 200);
  if (status === 401) return { ok: false, code: "bad_key", error: "The video maker turned down BeeZilla's key." };
  if (status === 402) {
    return { ok: false, code: "no_credit", error: "The video maker's account is out of credit, so no video was started. Nothing was charged." };
  }
  if (status === 403) {
    return {
      ok: false,
      code: "refused",
      error: said ? `The video maker refused this one: ${said}` : "The video maker refused this one. Nothing was charged.",
    };
  }
  if (status === 429) {
    return { ok: false, code: "busy", retryable: true, error: "The video maker is busy right now — try again in a minute." };
  }
  if (status === 400 || status === 413) {
    return { ok: false, code: "invalid_input", error: said ? `The video maker couldn't take that: ${said}` : "The video maker couldn't take that request." };
  }
  return { ok: false, code: "provider_error", error: `The video maker answered ${status}.` };
}

/**
 * Start one clip. Returns in a second or two; the video takes a minute or more.
 * The caller records ownership BEFORE handing the id to the page (startClipJob).
 */
export async function startClip(ask: ClipAsk): Promise<ClipStarted | ClipFailure> {
  if (!clipConfigured()) {
    return { ok: false, code: "not_configured", error: "Real video isn't switched on here yet." };
  }
  const scene = String(ask.scene || "").replace(/\s+/g, " ").trim();
  if (!scene && !ask.firstFrame) {
    return { ok: false, code: "no_words", error: "Say what the video should show." };
  }
  if (ask.firstFrame && !/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(ask.firstFrame)) {
    return { ok: false, code: "bad_picture", error: "That picture can't start a video." };
  }
  const model = clipModel();
  const api = clipApi();
  const caps = await clipCaps(model);
  if (ask.firstFrame && !caps.firstFrame) {
    return { ok: false, code: "no_first_frame", error: "This video maker can't start from a picture." };
  }
  const built = clipBody(api, model, { ...ask, scene }, caps);
  let res: Response;
  try {
    res = await fetch(`${clipBase()}/videos`, {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify(built.body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    // Only a connection that was never made is surely no order.
    const why = String(((e as Error).cause as { code?: unknown } | undefined)?.code ?? "");
    const never = /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)$/.test(why);
    return { ok: false, code: "unreachable", retryable: true, sent: !never, error: `Could not reach the video maker: ${(e as Error).message.slice(0, 120)}` };
  }
  const text = await res.text().catch(() => "");
  // A 503 turned it away; any other 5xx may have come after the order was taken.
  if (!res.ok) return { ...explain(res.status, text), ...(res.status >= 500 && res.status !== 503 ? { sent: true } : {}) };
  let j: { id?: unknown; status?: unknown };
  try {
    j = JSON.parse(text) as typeof j;
  } catch {
    return { ok: false, code: "bad_response", sent: true, error: "The video maker answered without a job." };
  }
  const providerId = String(j.id ?? "");
  if (!PROVIDER_ID.test(providerId)) {
    return { ok: false, code: "bad_response", sent: true, error: "The video maker answered without a job." };
  }
  return {
    ok: true,
    jobId: CLIP_PREFIX + providerId,
    providerId,
    state: String(j.status ?? "") === "in_progress" ? "running" : "queued",
    etaMinutes: built.seconds > 8 ? 4 : 2,
    model,
    seconds: built.seconds,
    aspect: built.aspect,
  };
}

/** Pure: the provider's poll answer in BeeZilla's four states. */
export function readClipAnswer(raw: unknown, providerId: string, api: ClipApi, base: string): ClipRead {
  const j = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const status = String(j.status ?? "").toLowerCase();
  const err = j.error;
  const errText = typeof err === "string" ? err : err && typeof err === "object" ? String((err as { message?: unknown }).message ?? "") : "";
  if (status === "completed" || status === "succeeded" || status === "done") {
    // OpenRouter names the file's own address (its regional host, with the output's
    // index): use it as given when it is the provider's. Otherwise, and for the
    // OpenAI shape, the documented content route.
    const urls = api === "openrouter" && Array.isArray(j.unsigned_urls) ? (j.unsigned_urls as unknown[]).map(String) : [];
    const first = urls.find((u) => sameProvider(u, base));
    return { ok: true, state: "done", contentUrl: first || `${base}/videos/${encodeURIComponent(providerId)}/content` };
  }
  if (status === "failed" || status === "cancelled" || status === "canceled" || status === "expired") {
    const why = errText.replace(/\s+/g, " ").trim().slice(0, 200);
    return {
      ok: true,
      state: "failed",
      message: status === "expired"
        ? "The video maker ran out of time on this one. Nothing was charged."
        : why
          ? `The video maker couldn't make it: ${why}`
          : "The video maker couldn't make it.",
    };
  }
  if (status === "in_progress" || status === "processing" || status === "running") return { ok: true, state: "running" };
  return { ok: true, state: "queued" };
}

/** GET /videos/<id>: where the job is. */
export async function readClip(providerId: string): Promise<ClipRead | ClipFailure> {
  if (!clipConfigured()) return { ok: false, code: "not_configured", error: "Real video isn't switched on here yet." };
  if (!PROVIDER_ID.test(providerId)) return { ok: false, code: "bad_job", error: "That is not a video job." };
  const base = clipBase();
  let res: Response;
  try {
    res = await fetch(`${base}/videos/${encodeURIComponent(providerId)}`, {
      headers: authHeaders(false),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    return { ok: false, code: "unreachable", retryable: true, error: `Could not reach the video maker: ${(e as Error).message.slice(0, 120)}` };
  }
  const text = await res.text().catch(() => "");
  if (res.status === 404) return { ok: false, code: "no_such_job", retryable: true, error: "The video maker has no such job (yet)." };
  if (!res.ok) {
    const f = explain(res.status, text);
    return { ...f, retryable: f.retryable || res.status >= 500 };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, code: "bad_response", retryable: true, error: "The video maker answered with something that is not JSON." };
  }
  return readClipAnswer(raw, providerId, clipApi(), base);
}

/** The finished video's bytes. Only ever fetched from the provider's own host. */
export async function fetchClip(contentUrl: string): Promise<{ ok: true; bytes: Buffer; contentType: string } | ClipFailure> {
  if (!clipConfigured()) return { ok: false, code: "not_configured", error: "Real video isn't switched on here yet." };
  if (!sameProvider(contentUrl)) return { ok: false, code: "bad_url", error: "The finished video is somewhere BeeZilla won't fetch from." };
  // Redirects are followed by hand, and only to the provider itself: the file is stored in the
  // person's Library, so a redirect elsewhere (an internal address) must never be read back.
  let res: Response | null = null;
  let url = contentUrl;
  for (let hop = 0; hop < 4; hop += 1) {
    try {
      res = await fetch(url, { headers: authHeaders(false), redirect: "manual", signal: AbortSignal.timeout(180_000) });
    } catch (e) {
      return { ok: false, code: "unreachable", retryable: true, error: `Could not fetch the finished video: ${(e as Error).message.slice(0, 120)}` };
    }
    if (res.status < 300 || res.status >= 400) break;
    const next = res.headers.get("location") || "";
    let resolved = "";
    try {
      resolved = new URL(next, url).toString();
    } catch {
      resolved = "";
    }
    if (!resolved || !sameProvider(resolved)) {
      return { ok: false, code: "bad_url", error: "The video maker sent the finished video somewhere BeeZilla won't fetch from." };
    }
    url = resolved;
    res = null;
  }
  if (!res) return { ok: false, code: "bad_url", error: "The video maker kept sending the finished video somewhere else." };
  // Made, but not handed over yet (a 409; a 404 from a region that hasn't caught up).
  if (res.status === 409 || res.status === 404) {
    return { ok: false, code: "not_ready", retryable: true, error: "The video is almost ready." };
  }
  if (!res.ok) {
    await res.text().catch(() => "");
    return {
      ok: false,
      code: res.status === 410 ? "gone" : "fetch_failed",
      retryable: res.status === 429 || res.status >= 500,
      error: res.status === 410
        ? "The video was made, but the video maker no longer has the file."
        : "The video was made, but BeeZilla couldn't fetch it from the video maker.",
    };
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength < 1024) return { ok: false, code: "empty", error: "The video maker sent back an empty file." };
  if (bytes.byteLength > 200 * 1024 * 1024) return { ok: false, code: "too_big", error: "The finished video is too big to keep." };
  const type = (res.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
  return { ok: true, bytes, contentType: /^video\//.test(type) ? type : "video/mp4" };
}
