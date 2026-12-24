/**
 * Image generation.
 *
 * The provider has no /images/generations endpoint — image models answer on
 * /chat/completions and return their picture in `choices[0].message.images[0]
 * .image_url.url` as a `data:image/png;base64,...` URL. Verified live:
 * google/gemini-3-pro-image returned 5.2 MB of PNG for one prompt.
 *
 * Same rule as music: the capability is performed by the harness, never left to
 * the model to decide to call.
 */
import { createHash } from "node:crypto";
import { getSql } from "@/lib/db";
import { hostBlocked } from "./website";
import { traceModel } from "./boardTrace";
import { noLocalAi } from "./localAi";

const env = (k: string) => (process.env[k] ?? "").trim();
const BASE_URL = env("BZ_CHAT_BASE_URL") || "https://inference-api.nousresearch.com/v1";
const API_KEY = env("BZ_CHAT_KEY");
const IMAGE_MODEL = env("BZ_IMAGE_MODEL") || "google/gemini-3-pro-image";

export function artConfigured(): boolean {
  return Boolean(API_KEY);
}

export function imageModel(): string {
  return IMAGE_MODEL;
}

// ── Picture models and proportions (owner, 2026-12-08: "a model selector allowing you to choose
// what sort of edit you want, the proportions you want, 1:1, 16:9") ──────────────────────────

/** One picture model the person may choose, and what it is good at. */
export interface ImageModelChoice {
  id: string;
  label: string;
  note: string;
}

/** The proportions offered. "keep" = the picture's own shape (a new picture: square). */
export const ASPECTS = ["keep", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"] as const;
export type Aspect = (typeof ASPECTS)[number];

export function isAspect(v: unknown): v is Aspect {
  return typeof v === "string" && (ASPECTS as readonly string[]).includes(v);
}

/** "google/gemini-3-pro-image" → "Gemini 3 Pro Image". */
export function modelWords(id: string): string {
  const name = String(id || "").split("/").pop() || String(id || "");
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b(gpt|glm|flux|sdxl|sd)\b/gi, (m) => m.toUpperCase())
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .trim() || "Picture model";
}

/** What a model is good at, when its family is known; the person sees it under the name. */
function noteFor(id: string): string {
  const m = id.toLowerCase();
  if (/gemini|nano.?banana/.test(m)) return "Keeps your picture and changes just what you say";
  if (/gpt|openai|dall/.test(m)) return "Follows long, detailed instructions";
  if (/flux.*kontext|kontext/.test(m)) return "Careful edits that keep the rest exactly";
  if (/flux/.test(m)) return "Photographic detail and texture";
  if (/seedream|seededit/.test(m)) return "Bold restyles and new scenes";
  if (/recraft/.test(m)) return "Clean design, logos and vector looks";
  if (/ideogram/.test(m)) return "Words and lettering inside the picture";
  return "BeeZilla's picture maker";
}

/**
 * The picture models offered on this deployment. BZ_IMAGE_MODELS lists them
 * ([{ "model": "…", "label": "…", "note": "…" }], at most 8); without it, the one picture
 * model BeeZilla is set up with. Only a listed model is ever sent to the provider.
 */
export function imageModels(): ImageModelChoice[] {
  const out: ImageModelChoice[] = [];
  const raw = env("BZ_IMAGE_MODELS");
  if (raw) {
    try {
      const list = JSON.parse(raw) as unknown;
      if (Array.isArray(list)) {
        for (const x of list.slice(0, 8)) {
          const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
          const id = String(o.model ?? o.id ?? "").trim().slice(0, 120);
          if (!id || !/^[A-Za-z0-9._:/@-]+$/.test(id) || out.some((m) => m.id === id)) continue;
          out.push({
            id,
            label: String(o.label ?? "").trim().slice(0, 60) || modelWords(id),
            note: String(o.note ?? "").trim().slice(0, 120) || noteFor(id),
          });
        }
      }
    } catch {
      console.warn("[buzzy/art] BZ_IMAGE_MODELS is not valid JSON — offering the one picture model");
    }
  }
  if (!out.length) out.push({ id: IMAGE_MODEL, label: modelWords(IMAGE_MODEL), note: noteFor(IMAGE_MODEL) });
  return out;
}

/** A model the person chose, if it is one offered here; otherwise the default. */
export function pickImageModel(asked: unknown): string {
  const id = typeof asked === "string" ? asked.trim() : "";
  const list = imageModels();
  return list.find((m) => m.id === id)?.id ?? list[0]!.id;
}

/** Width over height of an aspect like "16:9". */
export function ratioOf(aspect: string): number | null {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(aspect);
  if (!m) return null;
  const w = Number(m[1]), h = Number(m[2]);
  return w > 0 && h > 0 ? w / h : null;
}

/** A picture's size, read from its first bytes (PNG, JPEG, GIF, WebP). Null when it can't be read. */
/** A JPEG's EXIF orientation from its APP1 block at `at` (1 = as stored). 5 to 8 mean it is shown
 *  turned a quarter, as a phone held upright writes it. */
function exifOrientation(buf: Buffer, at: number, len: number): number {
  try {
    if (buf.toString("latin1", at + 4, at + 10) !== "Exif\0\0") return 1;
    const tiff = at + 10, end = Math.min(buf.length, at + 2 + len);
    const little = buf.toString("latin1", tiff, tiff + 2) === "II";
    const u16 = (o: number) => (little ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
    const ifd = tiff + (little ? buf.readUInt32LE(tiff + 4) : buf.readUInt32BE(tiff + 4));
    for (let e = ifd + 2, k = u16(ifd); k > 0 && e + 12 <= end; k--, e += 12) if (u16(e) === 0x0112) return u16(e + 8);
  } catch { /* unreadable: as stored */ }
  return 1;
}

/** The size a picture is shown at (a JPEG that says it is turned counts turned). */
export function imageSize(buf: Buffer): { w: number; h: number } | null {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const kind = buf.toString("ascii", 12, 16);
      if (kind === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (kind === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2, turned = false;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const marker = buf[i + 1]!;
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          const w = buf.readUInt16BE(i + 7), h = buf.readUInt16BE(i + 5);
          return turned ? { w: h, h: w } : { w, h };
        }
        if (marker === 0xe1 && exifOrientation(buf, i, len) >= 5) turned = true;
        i += 2 + len;
      }
    }
  } catch { /* unreadable: no size */ }
  return null;
}

/**
 * The picture trimmed from its centre to the asked shape, when the model sent another shape back
 * (some ignore the ratio: Google's own forum reports it for Gemini). A picture already within 2% of
 * the shape, or one that can't be decoded (not PNG or JPEG), comes back as it was.
 */
export async function fitAspect(bytes: Buffer, contentType: string, ratio: number | null): Promise<{ bytes: Buffer; contentType: string; trimmed: boolean }> {
  const same = { bytes, contentType, trimmed: false };
  if (!ratio) return same;
  const size = imageSize(bytes);
  if (!size || !size.w || !size.h) return same;
  const now = size.w / size.h;
  if (Math.abs(now - ratio) / ratio <= 0.02) return same;
  const w = now > ratio ? Math.max(1, Math.round(size.h * ratio)) : size.w;
  const h = now > ratio ? size.h : Math.max(1, Math.round(size.w / ratio));
  const x0 = Math.floor((size.w - w) / 2), y0 = Math.floor((size.h - h) / 2);
  try {
    const isPng = bytes.readUInt32BE(0) === 0x89504e47;
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (!isPng && !isJpeg) return same;
    const { PNG } = await import("pngjs");
    let data: Buffer, width: number;
    if (isPng) {
      const png = PNG.sync.read(bytes);
      data = png.data; width = png.width;
    } else {
      const jpeg = (await import("jpeg-js")).default;
      const raw = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 512 });
      data = Buffer.from(raw.data); width = raw.width;
    }
    const out = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y++) {
      const from = ((y0 + y) * width + x0) * 4;
      data.copy(out.data, y * w * 4, from, from + w * 4);
    }
    return { bytes: PNG.sync.write(out), contentType: "image/png", trimmed: true };
  } catch {
    return same;
  }
}

export interface ArtResult {
  ok: boolean;
  bytes?: Buffer;
  contentType?: string;
  code?: string;
  error?: string;
  ms?: number;
  model?: string;
}

/** What a picture is made with: references (data URLs), the model, and the shape. */
export interface ImageOptions {
  referenceImages?: string[];
  /** One of imageModels(); anything else is the default model. */
  model?: string;
  /** "16:9" and the like; "keep" or nothing leaves the shape to the model. */
  aspect?: string;
  /** An exact width-over-height (a picture keeping its own shape), when no named aspect fits it. */
  ratio?: number;
  /** "1K" | "2K" | "4K" (a video book asks for 2K). */
  size?: string;
  /** Also say the shape in words and trim the picture to it, as the board's Image tool does. */
  exactShape?: boolean;
}

/** The offered aspect nearest a width-over-height, when one is within 3% of it. */
export function nearestAspect(ratio: number): Aspect | null {
  let best: Aspect | null = null, gap = Infinity;
  for (const a of ASPECTS) {
    const r = ratioOf(a);
    if (!r) continue;
    const d = Math.abs(r - ratio) / ratio;
    if (d < gap) { gap = d; best = a; }
  }
  return gap <= 0.03 ? best : null;
}

/**
 * Turn a board or a prompt into one image.
 *
 * `aspect` ("16:9") and `size` ("1K" | "2K" | "4K") are asked for the way Gemini image models take them
 * on OpenAI-style gateways (`image_config`); a gateway that refuses the field (400/422) is asked again
 * without it, so a picture still comes back (a video book crops it to shape). With `exactShape` the
 * shape is also said in words and the picture is trimmed to it here (the board's Image tool).
 */
export async function generateImage(prompt: string, opts?: ImageOptions): Promise<ArtResult> {
  const model = pickImageModel(opts?.model);
  // The "How it works" box (boardTrace.ts): making a picture is a model call too.
  const span = traceModel({ model, url: `${BASE_URL}/chat/completions`, purpose: "make a picture" });
  const out = await generateImageOnce(prompt, { ...opts, model });
  if (out.ok) span.done(`Made a picture (${out.contentType || "image"}, ${Math.round((out.bytes?.byteLength ?? 0) / 1024).toLocaleString("en-US")} KB)`, { served: out.model });
  else span.fail(String(out.error || out.code || "No picture came back").slice(0, 200));
  return out;
}

/**
 * In the app, pictures go through the person's BeeZilla account (inference-gateway.nitro.ts), whose
 * answer names the plan when the plan is the reason. Said in words, not as a provider error.
 */
function planRefusal(text: string): string | null {
  try {
    const j = JSON.parse(text) as { code?: unknown; plan?: unknown };
    if (typeof j.plan !== "string" || (j.code !== "model_not_allowed" && j.code !== "plan_required")) return null;
    return `your BeeZilla account is on the ${j.plan.slice(0, 20)} plan, which doesn't include pictures. A paid plan does, and so does your own AI key in Settings`;
  } catch {
    return null;
  }
}

async function generateImageOnce(prompt: string, opts: ImageOptions & { model: string }): Promise<ArtResult> {
  const started = Date.now();
  const model = opts.model;
  // The shape goes to the model as image_config (the Gemini picture models read it) and, for the
  // board's Image tool, in words too (every picture model reads them). A provider that refuses the
  // field gets the call again without it.
  const named = opts.aspect && opts.aspect !== "keep" ? opts.aspect : opts.ratio ? nearestAspect(opts.ratio) : null;
  // Only an exact-shape request is trimmed: the ratio stays null otherwise.
  const ratio = !opts.exactShape ? null : named ? ratioOf(named) : opts.ratio && opts.ratio > 0 ? opts.ratio : null;
  if (ratio && named) prompt = `${prompt}\n\nMake the picture ${named} (width:height).`;
  else if (ratio) prompt = `${prompt}\n\nKeep the picture's own shape (${ratio.toFixed(2)} times as wide as it is tall).`;
  const off = noLocalAi();
  if (!API_KEY || off) return { ok: false, code: "not_configured", error: off?.says ?? "BZ_CHAT_KEY is not set" };

  // Board references arrive as data URLs; the provider accepts them inline, so the
  // drawing the owner made IS the conditioning and not merely a description of it.
  const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt.slice(0, 4000) }];
  for (const ref of (opts?.referenceImages ?? []).slice(0, 4)) {
    if (typeof ref === "string" && ref.startsWith("data:image/")) {
      content.push({ type: "image_url", image_url: { url: ref } });
    }
  }

  const imageConfig: Record<string, string> = {};
  if (named && /^\d{1,2}:\d{1,2}$/.test(named)) imageConfig.aspect_ratio = named;
  if (opts.size && /^[124]K$/.test(opts.size)) imageConfig.image_size = opts.size;
  const ask = (withConfig: boolean) =>
    fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content }],
        modalities: ["image", "text"],
        ...(withConfig && Object.keys(imageConfig).length ? { image_config: imageConfig } : {}),
      }),
      signal: AbortSignal.timeout(180_000),
    });
  let res: Response;
  try {
    res = await ask(true);
    if ((res.status === 400 || res.status === 422) && Object.keys(imageConfig).length) {
      await res.text().catch(() => "");
      res = await ask(false);
    }
  } catch (err) {
    return {
      ok: false,
      code: "provider_unreachable",
      error: err instanceof Error ? err.message : "network error",
      ms: Date.now() - started,
    };
  }

  try {
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const plan = planRefusal(text);
      if (plan) return { ok: false, code: "provider_plan_required", error: plan, ms: Date.now() - started };
      return {
        ok: false,
        code: res.status === 402 ? "provider_plan_required" : "provider_error",
        error: `provider ${res.status}: ${text.slice(0, 300)}`,
        ms: Date.now() - started,
      };
    }

    const body = (await res.json().catch(() => null)) as unknown;
    const picked = pickImageUrl(body);
    if (!picked.url) {
      // The shape is logged, never the payload: an image response is megabytes of
      // base64 and printing it is both useless and a leak. Key names and part types
      // are what tell the next reader whether the provider changed its envelope.
      console.warn(
        "[buzzy/art] no image in the provider payload:",
        JSON.stringify(describePayload(body)).slice(0, 800),
        picked.reason ? `(reason: ${picked.reason})` : "",
      );
      return {
        ok: false,
        code: "no_image",
        error: picked.reason || "the provider answered without an image",
        ms: Date.now() - started,
      };
    }

    // Only the data URL header needs a pattern; the payload can be many megabytes.
    const inline = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(picked.url.slice(0, 96));
    if (inline) {
      const bytes = Buffer.from(picked.url.slice(inline[0].length), "base64");
      if (!bytes.byteLength) {
        return { ok: false, code: "no_image", error: "decoded image was empty", ms: Date.now() - started };
      }
      const fitted = await fitAspect(bytes, inline[1]!, ratio);
      return { ok: true, bytes: fitted.bytes, contentType: fitted.contentType, ms: Date.now() - started, model };
    }

    // Not every deployment inlines the bytes. A signed or plain https URL is just
    // as much an image; fetch it now, because the provider's links expire and the
    // Library must hold the bytes, not a link that dies tomorrow.
    if (/^https?:\/\//i.test(picked.url)) {
      const got = await fetchImageUrl(picked.url, started);
      if (got.ok && got.bytes && ratio) {
        const fitted = await fitAspect(got.bytes, got.contentType || "image/png", ratio);
        return { ...got, bytes: fitted.bytes, contentType: fitted.contentType, model };
      }
      return got.ok ? { ...got, model } : got;
    }

    return {
      ok: false,
      code: "no_image",
      error: `image arrived in an unsupported form: ${picked.url.slice(0, 24)}…`,
      ms: Date.now() - started,
    };
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error("Could not process the image response");
    const redact = (value: string) => value.replace(/data:image\/[^\s)]+/gi, "[image data]");
    console.error("[buzzy/art] could not process the image response", redact(error.stack ?? error.message));
    return { ok: false, code: "response_error", error: redact(error.message).slice(0, 200), ms: Date.now() - started };
  }
}

/** The image URL inside a chat-completions payload, whatever envelope it used. */
export function pickImageUrl(body: unknown): { url?: string; reason?: string } {
  const b = body as Record<string, any> | null;
  const choices = Array.isArray(b?.choices) ? b!.choices : [];
  const choice = choices[0] ?? {};
  const msg = choice.message ?? {};

  // 1. `message.images[]` — the shape this provider uses today. Accept a bare
  //    string, `image_url` as an object or a string, `url`, or raw base64.
  const images = Array.isArray(msg.images) ? msg.images : [];
  for (const im of images) {
    if (typeof im === "string" && im) return { url: im };
    const cand =
      (typeof im?.image_url === "string" ? im.image_url : undefined) ??
      im?.image_url?.url ??
      im?.url ??
      im?.b64_json;
    if (typeof cand === "string" && cand) {
      return { url: /^[A-Za-z0-9+/=]+$/.test(cand) && cand.length > 64 ? `data:image/png;base64,${cand}` : cand };
    }
  }

  // 2. `message.content` as an array of parts — the OpenAI-compatible image
  //    extension (`{type:"image_url", image_url:{url}}`), and the Gemini-ish
  //    `{type:"image", source:{data}}` / `{type:"output_image", url}` cousins.
  const parts = Array.isArray(msg.content) ? msg.content : [];
  for (const p of parts) {
    if (typeof p === "string") {
      const dataUrl = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/i.exec(p);
      if (dataUrl) return { url: dataUrl[0] };
      continue;
    }
    const type = typeof p?.type === "string" ? p.type : "";
    if (!/image/i.test(type) && !p?.image_url && !p?.inline_data && !p?.inlineData) continue;
    const cand =
      (typeof p?.image_url === "string" ? p.image_url : undefined) ??
      p?.image_url?.url ??
      p?.url ??
      p?.inline_data?.data ??
      p?.inlineData?.data;
    if (typeof cand === "string" && cand) {
      const mimeHint = p?.inline_data?.mime_type ?? p?.inlineData?.mimeType;
      const mime = typeof mimeHint === "string" && /^image\/[a-z0-9.+-]{1,40}$/i.test(mimeHint) ? mimeHint : "image/png";
      const isBare = /^[A-Za-z0-9+/=]+$/.test(cand) && cand.length > 64;
      return { url: isBare ? `data:${mime};base64,${cand}` : cand };
    }
  }

  // 3. `message.content` as a plain string that carries a data URL.
  if (typeof msg.content === "string") {
    const dataUrl = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/i.exec(msg.content);
    if (dataUrl) return { url: dataUrl[0] };
  }

  const refusal = msg.refusal ?? choice.finish_reason;
  return {
    reason:
      "the provider answered without an image" +
      (typeof refusal === "string" && refusal ? ` (${refusal.slice(0, 120)})` : ""),
  };
}

/** Key names and part types only — never a value that could be a payload. */
export function describePayload(body: unknown): Record<string, unknown> {
  const b = body as Record<string, any> | null;
  if (!b || typeof b !== "object") return { body: typeof b };
  const choice = (Array.isArray(b.choices) ? b.choices[0] : null) as Record<string, any> | null;
  const msg = (choice?.message ?? {}) as Record<string, any>;
  const content = msg.content;
  const keys = (v: object) => Object.keys(v).slice(0, 16);
  const shape = (v: unknown): string => typeof v === "string" ? "string(" + v.length + ")" : v === null ? "null" : typeof v;
  const tag = (v: unknown): string => typeof v === "string" ? v.slice(0, 40) : shape(v);
  const scheme = (v: unknown) =>
    typeof v === "string" ? (v.startsWith("data:") ? `data:${v.slice(5, 20)}` : /^https?:/i.test(v) ? "https:" : shape(v)) : shape(v);
  return {
    top: keys(b),
    choice: choice ? keys(choice) : null,
    finish_reason: tag(choice?.finish_reason),
    message: keys(msg),
    content: Array.isArray(content)
      ? content.slice(0, 12).map((p: any) => ({ type: tag(p?.type), keys: p && typeof p === "object" ? keys(p) : shape(p) }))
      : shape(content),
    images: Array.isArray(msg.images)
      ? msg.images.slice(0, 12).map((im: any) => (typeof im === "string" ? scheme(im) : {
        keys: im && typeof im === "object" ? keys(im) : [],
        url: scheme(im?.image_url?.url ?? im?.url),
      }))
      : shape(msg.images),
    refusal: shape(msg.refusal),
  };
}

/** Fetch an image the provider linked to rather than inlined.
 *
 *  The link is model-supplied, so it is untrusted input: https only, no
 *  credentials, no port but 443 — and every hop, the first and any redirect,
 *  must resolve to a public address. Refusing only the first URL would leave
 *  a public URL free to redirect at 169.254.169.254. The address rule itself
 *  lives in website.ts (hostBlocked) so there is one SSRF rule, not two.
 */
export async function fetchImageUrl(url: string, started: number): Promise<ArtResult> {
  const MAX = 32 * 1024 * 1024;
  const refused = (error: string): ArtResult => ({
    ok: false,
    code: "image_url_blocked",
    error,
    ms: Date.now() - started,
  });

  let current = normalizeImageUrl(url);
  if (!current) {
    return refused("the provider's image link was not a plain https address, so it was not fetched");
  }

  try {
    for (let hop = 0; hop < 4; hop += 1) {
      const gate = await hostBlocked(new URL(current).hostname);
      if (gate === "blocked") {
        return refused("the provider's image link pointed at a private, loopback or link-local address, so it was not fetched");
      }
      if (gate === "missing") {
        return { ok: false, code: "image_download_failed", error: "the image link did not resolve", ms: Date.now() - started };
      }
      const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) {
          return { ok: false, code: "image_download_failed", error: "the image link redirected nowhere", ms: Date.now() - started };
        }
        current = normalizeImageUrl(new URL(loc, current).toString());
        if (!current) return refused("the image link redirected somewhere other than a plain https address, so it was not fetched");
        continue;
      }
      if (!res.ok) {
        return { ok: false, code: "image_download_failed", error: `image link answered ${res.status}`, ms: Date.now() - started };
      }
      const type = (res.headers.get("content-type") || "").split(";")[0]!.trim();
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.byteLength) {
        return { ok: false, code: "no_image", error: "linked image was empty", ms: Date.now() - started };
      }
      if (buf.byteLength > MAX) {
        return { ok: false, code: "no_image", error: `linked image was ${buf.byteLength} bytes — too large to store`, ms: Date.now() - started };
      }
      if (type && !/^image\//i.test(type)) {
        return { ok: false, code: "no_image", error: `image link answered ${type}, not an image`, ms: Date.now() - started };
      }
      return {
        ok: true,
        bytes: buf,
        contentType: /^image\//i.test(type) ? type : sniffImageType(buf),
        ms: Date.now() - started,
        model: IMAGE_MODEL,
      };
    }
    return { ok: false, code: "image_download_failed", error: "the image link redirected in a loop", ms: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      code: "image_download_failed",
      error: err instanceof Error ? err.message : "image link could not be read",
      ms: Date.now() - started,
    };
  }
}

/**
 * The part of the guard that needs no DNS: scheme, credentials, port and
 * obviously-local names. Returns the cleaned URL, or null when the link is
 * not fetchable at all. `hostBlocked` adds the address check on top.
 */
export function normalizeImageUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== "443") return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return null;
  u.hash = "";
  u.hostname = host;
  return u.toString();
}

/** A stored image must be labelled honestly; magic bytes settle it. */
export function sniffImageType(buf: Buffer): string {
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a") return "image/gif";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "image/png";
}

/** Same storage the audio path uses: one asset table, one download route. */
export async function storeImage(
  userId: string,
  bytes: Buffer,
  filename: string,
  contentType: string,
): Promise<{ id: number; bytes: number; duplicate: boolean }> {
  const sql = await getSql();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const inserted = await sql<{ id: number }>`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
    VALUES (${userId}, ${sha256}, ${filename}, ${filename}, ${contentType}, ${bytes.byteLength}, ${bytes})
    ON CONFLICT (user_id, sha256) DO NOTHING
    RETURNING id
  `;
  if (inserted.length) return { id: Number(inserted[0]!.id), bytes: bytes.byteLength, duplicate: false };
  const existing = await sql<{ id: number }>`
    SELECT id FROM buzzy_assets WHERE user_id = ${userId} AND sha256 = ${sha256} LIMIT 1
  `;
  return { id: Number(existing[0]?.id ?? 0), bytes: bytes.byteLength, duplicate: true };
}
