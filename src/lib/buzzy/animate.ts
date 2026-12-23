/**
 * BeeZilla animates pictures: it finds a picture's separate parts, plans how they move,
 * and makes the frames (an image sequence) and a looping GIF itself.
 *
 * Owner, 2026-11-30, handing over 25 face expressions and the blank BeeZilla head: "use
 * Beezilla itself to animate each one of these into a GIF … we keep testing Beezilla to see
 * if it can understand the different images when they're placed on the whiteboard, and can
 * create an image sequence that we can turn into a GIF. Because Beezilla should be able to do
 * all of it except for the rendering of the GIF, probably. But we should still try to make it
 * so it can do the whole pipeline."
 *
 * How the work is split, and why:
 *  - A model that can see gets the picture (numbered marks on its parts) and the parts in
 *    words, and writes a short motion plan in plain lines: "blink 1 2 at 58%-72%". It never
 *    draws: a picture model redraws a face a little differently in every frame, so a GIF made
 *    that way flickers and loses the owner's art.
 *  - This file turns the plan into frames, deterministically: every frame is the owner's own
 *    pixels, moved, turned, squashed, faded or brightened. Same plan, same GIF.
 *  - With no model (Lockdown, a refused or failed look) the parts alone still give a plan
 *    (`fallbackPlan`), so asking for a GIF always gives a GIF.
 *
 * This file is pure: bytes in, bytes out. Asking the model and storing the files is
 * animateTurn.ts.
 */
import * as zlib from "node:zlib";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import * as gifencModule from "gifenc";

// gifenc's CommonJS build hides its names from Node's ESM loader (esbuild getters), while its
// ESM build (what the server bundle uses) exports them by name: take them from whichever came.
type Gifenc = typeof import("gifenc");
const gifenc: Gifenc = (gifencModule as unknown as { GIFEncoder?: unknown }).GIFEncoder
  ? (gifencModule as unknown as Gifenc)
  : ((gifencModule as unknown as { default: Gifenc }).default);
const { GIFEncoder, quantize, applyPalette } = gifenc;

// ── Pictures in and out ────────────────────────────────────────────────

/** A decoded picture: straight (not premultiplied) RGBA, 8 bits per channel. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Working pixels: premultiplied RGBA floats, 0..1. */
export interface Raster {
  w: number;
  h: number;
  d: Float32Array;
}

/** The biggest picture read at all (40 megapixels, e.g. 8000×5000). */
export const MAX_SOURCE_PIXELS = 40_000_000;
/** The side of the animation, at most (the frames and the GIF). */
export const ANIMATION_SIDE = 480;
/** A picture with a stage (the blank head) is shown at most this big. */
export const STAGE_SIDE = 560;

export type PictureKind = "png" | "jpeg" | "gif" | "webp" | "other";

export function sniffPicture(bytes: Uint8Array): PictureKind {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  return "other";
}

/** PNG and JPEG are read; anything else says what it is, in words a person can use. */
export function decodePicture(bytes: Uint8Array): Pixels | { error: string } {
  const kind = sniffPicture(bytes);
  try {
    if (kind === "png") {
      // The size is read from the header first: a small file can claim a huge picture, and
      // decoding it would take the server's memory before any check could run.
      if (bytes.length < 24) return { error: "the picture could not be read (cut short)" };
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      // Exactly one header, and first: a second one would give the decoder another size to use.
      let headers = 0;
      for (let at = 8; at + 8 <= bytes.length;) {
        const len = view.getUint32(at);
        const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
        if (type === "IHDR" && (++headers > 1 || at !== 8)) return { error: "the picture could not be read (a broken PNG)" };
        if (type === "IEND") break;
        at += 12 + len;
      }
      if (headers !== 1) return { error: "the picture could not be read (a broken PNG)" };
      const W = view.getUint32(16), H = view.getUint32(20);
      if (W * H > MAX_SOURCE_PIXELS) return { error: "the picture is too big to animate (over 40 megapixels)" };
      if (W < 8 || H < 8) return { error: "the picture is too small to animate (under 8 pixels)" };
      const png = PNG.sync.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      if (png.width !== W || png.height !== H) return { error: "the picture could not be read (its size doesn't match its header)" };
      return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) };
    }
    if (kind === "jpeg") {
      const j = jpeg.decode(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
        useTArray: true,
        formatAsRGBA: true,
        maxResolutionInMP: MAX_SOURCE_PIXELS / 1_000_000,
        maxMemoryUsageInMB: 640,
      });
      if (j.width < 8 || j.height < 8) return { error: "the picture is too small to animate (under 8 pixels)" };
      return { width: j.width, height: j.height, data: j.data };
    }
  } catch (e) {
    return { error: `the picture could not be read (${String((e as Error)?.message || e).slice(0, 80)})` };
  }
  if (kind === "gif") return { error: "it is a GIF already; send the still picture (PNG or JPEG) to animate it" };
  if (kind === "webp") return { error: "WebP pictures can't be animated yet; a PNG or JPEG copy can" };
  return { error: "only PNG and JPEG pictures can be animated" };
}

/**
 * The picture at working size: no side over `maxSide`, averaged by area (a box filter on
 * premultiplied colour, so see-through edges don't go dark).
 */
export function toRaster(px: Pixels, maxSide: number): Raster {
  const W = px.width, H = px.height, src = px.data;
  const scale = Math.min(1, maxSide / Math.max(W, H));
  const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
  // Horizontal pass: W×H bytes → w×H premultiplied floats.
  const xs = spans(W, w);
  const mid = new Float32Array(w * H * 4);
  for (let y = 0; y < H; y++) {
    const row = y * W * 4, out = y * w * 4;
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = xs.start[x]!; k < xs.start[x + 1]!; k++) {
        const i = row + xs.index[k]! * 4, wt = xs.weight[k]!;
        const al = src[i + 3]! / 255 * wt;
        r += src[i]! / 255 * al; g += src[i + 1]! / 255 * al; b += src[i + 2]! / 255 * al; a += al;
      }
      const o = out + x * 4;
      mid[o] = r; mid[o + 1] = g; mid[o + 2] = b; mid[o + 3] = a;
    }
  }
  return { w, h, d: resampleRows(mid, w, H, h) };
}

/** A raster at another size, area-averaged (shrinking) or bilinear (growing). */
export function resizeRaster(r: Raster, w: number, h: number): Raster {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  if (w === r.w && h === r.h) return { w, h, d: r.d.slice() };
  if (w <= r.w && h <= r.h) {
    const xs = spans(r.w, w);
    const mid = new Float32Array(w * r.h * 4);
    for (let y = 0; y < r.h; y++) {
      const row = y * r.w * 4, out = y * w * 4;
      for (let x = 0; x < w; x++) {
        let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
        for (let k = xs.start[x]!; k < xs.start[x + 1]!; k++) {
          const i = row + xs.index[k]! * 4, wt = xs.weight[k]!;
          c0 += r.d[i]! * wt; c1 += r.d[i + 1]! * wt; c2 += r.d[i + 2]! * wt; c3 += r.d[i + 3]! * wt;
        }
        const o = out + x * 4;
        mid[o] = c0; mid[o + 1] = c1; mid[o + 2] = c2; mid[o + 3] = c3;
      }
    }
    return { w, h, d: resampleRows(mid, w, r.h, h) };
  }
  const d = new Float32Array(w * h * 4);
  const sx = r.w / w, sy = r.h / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) sample(r, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5, d, (y * w + x) * 4, true);
  }
  return { w, h, d };
}

// Which source pixels make up each output pixel along one axis, and how much of each.
function spans(from: number, to: number): { start: Int32Array; index: Int32Array; weight: Float32Array } {
  const f = from / to;
  const start = new Int32Array(to + 1);
  const index: number[] = [], weight: number[] = [];
  for (let o = 0; o < to; o++) {
    start[o] = index.length;
    const a = o * f, b = (o + 1) * f;
    for (let s = Math.floor(a); s < Math.min(from, Math.ceil(b)); s++) {
      const cover = Math.min(b, s + 1) - Math.max(a, s);
      if (cover > 0) { index.push(s); weight.push(cover / f); }
    }
  }
  start[to] = index.length;
  return { start, index: Int32Array.from(index), weight: Float32Array.from(weight) };
}

function resampleRows(mid: Float32Array, w: number, H: number, h: number): Float32Array {
  if (H === h) return mid;
  const ys = spans(H, h);
  const out = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const o = y * w * 4;
    for (let k = ys.start[y]!; k < ys.start[y + 1]!; k++) {
      const row = ys.index[k]! * w * 4, wt = ys.weight[k]!;
      for (let i = 0; i < w * 4; i++) out[o + i] += mid[row + i]! * wt;
    }
  }
  return out;
}

/** Bilinear sample at (u, v) in pixel-centre coordinates, premultiplied, into out[o..o+3]. */
function sample(r: Raster, u: number, v: number, out: Float32Array, o: number, clamp: boolean): void {
  const x0 = Math.floor(u), y0 = Math.floor(v);
  const fx = u - x0, fy = v - y0;
  let c0 = 0, c1 = 0, c2 = 0, c3 = 0;
  for (let j = 0; j < 2; j++) {
    let yy = y0 + j;
    const wy = j ? fy : 1 - fy;
    if (wy === 0) continue;
    if (yy < 0 || yy >= r.h) { if (!clamp) continue; yy = yy < 0 ? 0 : r.h - 1; }
    for (let i = 0; i < 2; i++) {
      let xx = x0 + i;
      const wx = i ? fx : 1 - fx;
      if (wx === 0) continue;
      if (xx < 0 || xx >= r.w) { if (!clamp) continue; xx = xx < 0 ? 0 : r.w - 1; }
      const k = (yy * r.w + xx) * 4, wt = wx * wy;
      c0 += r.d[k]! * wt; c1 += r.d[k + 1]! * wt; c2 += r.d[k + 2]! * wt; c3 += r.d[k + 3]! * wt;
    }
  }
  out[o] = c0; out[o + 1] = c1; out[o + 2] = c2; out[o + 3] = c3;
}

// ── What the picture is made of ──────────────────────────────────────

export type Background = { kind: "clear" } | { kind: "solid"; r: number; g: number; b: number } | { kind: "busy" };

export interface Part {
  /** 1-based, in reading order (top row first, then left to right). */
  n: number;
  x0: number; y0: number; x1: number; y1: number;
  cx: number; cy: number;
  /** Solid pixels (not counting glow). */
  area: number;
  /** Mean colour of its solid pixels (straight, 0..1). */
  r: number; g: number; b: number;
  /** Its highest and lowest solid pixel (where its number goes on the planner's picture). */
  top: [number, number];
  bottom: [number, number];
}

export interface Analysis {
  w: number;
  h: number;
  bg: Background;
  parts: Part[];
  /** Per pixel: 0 = background or the still rest, n = part n (its glow included). */
  owner: Int16Array;
  /** The parts sit on a ring around one middle (a spinner). */
  ring: boolean;
  /** Two matching parts side by side (eyes): their numbers. */
  pair: [number, number] | null;
  /** Mean brightness of what is drawn (0 dark … 1 light), to pick a background that shows it. */
  light: number;
  /** The middle of what is drawn: the whole picture turns and grows around it. */
  mx: number;
  my: number;
}

/** At most this many parts are told apart; smaller pieces join the nearest one. */
export const MAX_PARTS = 16;

export function analyze(r: Raster): Analysis {
  const { w, h, d } = r;
  const n = w * h;
  const bg = findBackground(r);
  const core = new Uint8Array(n);
  const visible = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3]!;
    if (bg.kind === "clear") {
      if (a >= 0.38) core[i] = 1;
      if (a >= 0.02) visible[i] = 1;
    } else if (bg.kind === "solid") {
      if (a < 0.02) continue;
      const dist = Math.max(Math.abs(d[i * 4]! / a - bg.r), Math.abs(d[i * 4 + 1]! / a - bg.g), Math.abs(d[i * 4 + 2]! / a - bg.b));
      if (a >= 0.38 && dist >= 0.22) core[i] = 1;
      if (dist >= 0.06) visible[i] = 1;
    }
  }
  let lightSum = 0, lightN = 0;
  for (let i = 0; i < n; i++) {
    if (!core[i]) continue;
    const a = d[i * 4 + 3]!;
    lightSum += (0.2126 * d[i * 4]! + 0.7152 * d[i * 4 + 1]! + 0.0722 * d[i * 4 + 2]!) / a;
    lightN++;
  }
  const light = lightN ? lightSum / lightN : 0.5;
  const owner = new Int16Array(n);
  if (bg.kind === "busy") return { w, h, bg, parts: [], owner, ring: false, pair: null, light, mx: w / 2, my: h / 2 };

  // Connected pieces of solid pixels (8 neighbours).
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  type Piece = {
    id: number; area: number; sx: number; sy: number; x0: number; y0: number; x1: number; y1: number;
    r: number; g: number; b: number; top: [number, number]; bottom: [number, number];
  };
  const pieces: Piece[] = [];
  for (let s = 0; s < n; s++) {
    if (!core[s] || label[s]) continue;
    const p: Piece = { id: pieces.length + 1, area: 0, sx: 0, sy: 0, x0: w, y0: h, x1: 0, y1: 0, r: 0, g: 0, b: 0, top: [0, h], bottom: [0, -1] };
    pieces.push(p);
    let top = 0;
    stack[top++] = s;
    label[s] = p.id;
    while (top) {
      const i = stack[--top]!;
      const x = i % w, y = (i - x) / w;
      const a = d[i * 4 + 3]!;
      p.area++; p.sx += x; p.sy += y;
      p.r += d[i * 4]! / a; p.g += d[i * 4 + 1]! / a; p.b += d[i * 4 + 2]! / a;
      if (x < p.x0) p.x0 = x; if (x > p.x1) p.x1 = x; if (y < p.y0) p.y0 = y; if (y > p.y1) p.y1 = y;
      if (y < p.top[1]) p.top = [x, y];
      if (y > p.bottom[1]) p.bottom = [x, y];
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w || (!dx && !dy)) continue;
          const j = yy * w + xx;
          if (core[j] && !label[j]) { label[j] = p.id; stack[top++] = j; }
        }
      }
    }
  }
  // Pieces too small to be a part on their own that sit close together (a column of tear
  // dots, a dotted line) are one group; a group or piece big enough is a part. The biggest
  // MAX_PARTS of those are kept, and every other piece joins the nearest part (a highlight
  // inside an eye, the dot of a broken stroke), when one is near.
  const minArea = Math.max(6, Math.round(n * 0.0006));
  const near = Math.max(2, Math.round(Math.max(w, h) * 0.012));
  const gap = (p: { x0: number; y0: number; x1: number; y1: number }, q: { x0: number; y0: number; x1: number; y1: number }) =>
    Math.hypot(Math.max(q.x0 - p.x1, p.x0 - q.x1, 0), Math.max(q.y0 - p.y1, p.y0 - q.y1, 0));
  const parent = pieces.map((_, i) => i);
  const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const small = pieces.map((p, i) => (p.area < minArea ? i : -1)).filter((i) => i >= 0);
  // Only pieces in neighbouring cells are compared, so a picture of thousands of specks (a
  // dithered or noisy drawing) stays quick.
  const cell = Math.max(16, near * 2);
  const grid = new Map<number, number[]>();
  const cols = Math.ceil(w / cell) + 1;
  for (const i of small) {
    const p = pieces[i]!;
    for (let cy = Math.floor(Math.max(0, p.y0 - near) / cell); cy <= Math.floor((p.y1 + near) / cell); cy++) {
      for (let cx = Math.floor(Math.max(0, p.x0 - near) / cell); cx <= Math.floor((p.x1 + near) / cell); cx++) {
        const key = cy * cols + cx;
        const list = grid.get(key);
        if (list) list.push(i); else grid.set(key, [i]);
      }
    }
  }
  for (const list of grid.values()) {
    if (list.length > 400) continue;   // a solid field of specks is noise, not a dotted line
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const i = list[a]!, j = list[b]!;
      if (root(i) !== root(j) && gap(pieces[i]!, pieces[j]!) <= near) parent[root(i)] = root(j);
    }
  }
  type Group = { members: Piece[]; area: number; x0: number; y0: number; x1: number; y1: number };
  const groups = new Map<number, Group>();
  pieces.forEach((p, i) => {
    const k = p.area >= minArea ? -1 - i : root(i);
    const g = groups.get(k) ?? { members: [], area: 0, x0: w, y0: h, x1: 0, y1: 0 };
    g.members.push(p); g.area += p.area;
    g.x0 = Math.min(g.x0, p.x0); g.y0 = Math.min(g.y0, p.y0); g.x1 = Math.max(g.x1, p.x1); g.y1 = Math.max(g.y1, p.y1);
    groups.set(k, g);
  });
  const kept = [...groups.values()].filter((g) => g.area >= minArea).sort((a, b) => b.area - a.area).slice(0, MAX_PARTS);
  const reach = Math.max(w, h) * 0.08;
  const joinTo = new Map<number, Group | null>();
  for (const g of groups.values()) {
    if (kept.includes(g)) { for (const p of g.members) joinTo.set(p.id, g); continue; }
    let best: Group | null = null, bestD = Infinity;
    for (const q of kept) { const dd = gap(g, q); if (dd < bestD) { bestD = dd; best = q; } }
    for (const p of g.members) joinTo.set(p.id, best && bestD <= reach ? best : null);
  }
  // Reading order: rows of about an eighth of the height, then left to right.
  const rowH = Math.max(1, h / 8);
  const stats = new Map<Group, { area: number; cx: number; cy: number }>();
  for (const g of kept) {
    const members = pieces.filter((q) => joinTo.get(q.id) === g);
    const area = members.reduce((t, q) => t + q.area, 0);
    stats.set(g, { area, cx: members.reduce((t, q) => t + q.sx, 0) / area, cy: members.reduce((t, q) => t + q.sy, 0) / area });
  }
  const ordered = kept.slice().sort((a, b) => {
    const A = stats.get(a)!, B = stats.get(b)!;
    const ra = Math.floor(A.cy / rowH), rb = Math.floor(B.cy / rowH);
    return ra !== rb ? ra - rb : A.cx - B.cx;
  });
  const number = new Map<Group, number>();
  ordered.forEach((g, i) => number.set(g, i + 1));
  const parts: Part[] = ordered.map((g, i) => {
    const members = pieces.filter((q) => joinTo.get(q.id) === g);
    const st = stats.get(g)!;
    const sum = (k: "r" | "g" | "b") => members.reduce((t, q) => t + q[k], 0);
    const top = members.reduce((t, q) => (q.top[1] < t[1] ? q.top : t), [0, h] as [number, number]);
    const bottom = members.reduce((t, q) => (q.bottom[1] > t[1] ? q.bottom : t), [0, -1] as [number, number]);
    return {
      n: i + 1,
      x0: Math.min(...members.map((q) => q.x0)), y0: Math.min(...members.map((q) => q.y0)),
      x1: Math.max(...members.map((q) => q.x1)), y1: Math.max(...members.map((q) => q.y1)),
      cx: st.cx, cy: st.cy, area: st.area,
      r: sum("r") / st.area, g: sum("g") / st.area, b: sum("b") / st.area,
      top, bottom,
    };
  });
  // Every drawn pixel near a part goes with it (its glow, its soft edge): the nearest part's
  // solid pixels, by steps, up to `reach`. What is farther stays still.
  const dist = new Uint16Array(n).fill(65535);
  const queue = new Int32Array(n);
  let qh = 0, qt = 0;
  for (let i = 0; i < n; i++) {
    if (!label[i]) continue;
    const to = joinTo.get(label[i]!);
    if (!to) continue;
    owner[i] = number.get(to)!;
    dist[i] = 0;
    queue[qt++] = i;
  }
  const limit = Math.round(reach);
  while (qh < qt) {
    const i = queue[qh++]!;
    const x = i % w, y = (i - x) / w, nd = dist[i]! + 1;
    if (nd > limit) continue;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= w) continue;
        const j = yy * w + xx;
        if (!visible[j] || dist[j]! <= nd) continue;
        dist[j] = nd;
        owner[j] = owner[i]!;
        queue[qt++] = j;
      }
    }
  }
  // The drawing's own middle (a spinner a little below the picture's middle turns in place).
  const mx = parts.length ? (Math.min(...parts.map((p) => p.x0)) + Math.max(...parts.map((p) => p.x1)) + 1) / 2 : w / 2;
  const my = parts.length ? (Math.min(...parts.map((p) => p.y0)) + Math.max(...parts.map((p) => p.y1)) + 1) / 2 : h / 2;
  const ring = isRing(parts, w, h);
  return { w, h, bg, parts, owner, ring, pair: ring ? null : findPair(parts, w, h), light, mx, my };
}

function findBackground(r: Raster): Background {
  const { w, h, d } = r;
  let border = 0, clear = 0;
  const at = (x: number, y: number) => (y * w + x) * 4;
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(at(x, 0), at(x, h - 1));
  for (let y = 1; y < h - 1; y++) edge.push(at(0, y), at(w - 1, y));
  for (const k of edge) { border++; if (d[k + 3]! < 0.06) clear++; }
  if (clear / border >= 0.6) return { kind: "clear" };
  // The four corners agree on one colour, and most of the border is that colour.
  const k = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  const corner = (cx: number, cy: number) => {
    let r0 = 0, g0 = 0, b0 = 0, a0 = 0;
    for (let y = cy; y < cy + k; y++) for (let x = cx; x < cx + k; x++) {
      const i = at(x, y);
      r0 += d[i]!; g0 += d[i + 1]!; b0 += d[i + 2]!; a0 += d[i + 3]!;
    }
    return a0 > 0 ? [r0 / a0, g0 / a0, b0 / a0] : [0, 0, 0];
  };
  const cs = [corner(0, 0), corner(w - k, 0), corner(0, h - k), corner(w - k, h - k)];
  const mean = [0, 1, 2].map((c) => cs.reduce((s, v) => s + v[c]!, 0) / 4);
  const agree = cs.every((v) => v.every((c, i) => Math.abs(c - mean[i]!) <= 0.1));
  if (agree) {
    let same = 0;
    for (const i of edge) {
      const a = d[i + 3]! || 1e-6;
      if (Math.max(Math.abs(d[i]! / a - mean[0]!), Math.abs(d[i + 1]! / a - mean[1]!), Math.abs(d[i + 2]! / a - mean[2]!)) <= 0.16) same++;
    }
    if (same / border >= 0.7) return { kind: "solid", r: mean[0]!, g: mean[1]!, b: mean[2]! };
  }
  return { kind: "busy" };
}

function isRing(parts: Part[], w: number, h: number): boolean {
  if (parts.length < 5) return false;
  const mx = parts.reduce((s, p) => s + p.cx, 0) / parts.length;
  const my = parts.reduce((s, p) => s + p.cy, 0) / parts.length;
  const radii = parts.map((p) => Math.hypot(p.cx - mx, p.cy - my));
  const mean = radii.reduce((s, v) => s + v, 0) / radii.length;
  if (mean < Math.min(w, h) * 0.08) return false;
  const spread = Math.sqrt(radii.reduce((s, v) => s + (v - mean) ** 2, 0) / radii.length) / mean;
  // Spread around the middle, not bunched on one side.
  const angles = parts.map((p) => Math.atan2(p.cy - my, p.cx - mx)).sort((a, b) => a - b);
  let gap = 0;
  for (let i = 0; i < angles.length; i++) gap = Math.max(gap, (angles[(i + 1) % angles.length]! - angles[i]! + 2 * Math.PI) % (2 * Math.PI));
  return spread <= 0.15 && gap <= Math.PI * 0.75;
}

function findPair(parts: Part[], w: number, h: number): [number, number] | null {
  const big = parts.slice().sort((a, b) => b.area - a.area).slice(0, 4);
  let best: [number, number] | null = null, bestScore = Infinity;
  for (let i = 0; i < big.length; i++) for (let j = i + 1; j < big.length; j++) {
    const a = big[i]!, b = big[j]!;
    const [l, r] = a.cx < b.cx ? [a, b] : [b, a];
    const sizeRatio = Math.max(a.area, b.area) / Math.max(1, Math.min(a.area, b.area));
    const dy = Math.abs(a.cy - b.cy) / h;
    const apart = (r.cx - l.cx) / w;
    if (sizeRatio > 2.2 || dy > 0.12 || apart < 0.12) continue;
    // Mirrored about the middle reads as a pair of eyes.
    const mirror = Math.abs((l.cx + r.cx) / 2 - w / 2) / w;
    const score = sizeRatio + dy * 4 + mirror * 3;
    if (score < bestScore) { bestScore = score; best = [l.n, r.n]; }
  }
  return best;
}

const COLOUR_NAMES: Array<[string, number, number, number]> = [
  ["white", 1, 1, 1], ["light grey", 0.75, 0.75, 0.75], ["grey", 0.5, 0.5, 0.5], ["dark grey", 0.25, 0.25, 0.25], ["black", 0, 0, 0],
  ["red", 0.9, 0.15, 0.15], ["orange", 1, 0.55, 0.1], ["yellow", 1, 0.85, 0.1], ["green", 0.2, 0.75, 0.3], ["teal", 0.1, 0.6, 0.6],
  ["light blue", 0.65, 0.85, 1], ["blue", 0.2, 0.4, 0.95], ["purple", 0.55, 0.3, 0.85], ["pink", 1, 0.45, 0.7], ["light pink", 1, 0.75, 0.85],
  ["brown", 0.5, 0.3, 0.15],
];

export function colourName(r: number, g: number, b: number): string {
  let best = "grey", bestD = Infinity;
  for (const [name, cr, cg, cb] of COLOUR_NAMES) {
    const dd = (r - cr) ** 2 * 0.3 + (g - cg) ** 2 * 0.59 + (b - cb) ** 2 * 0.11;
    if (dd < bestD) { bestD = dd; best = name; }
  }
  return best;
}

function placeName(cx: number, cy: number, w: number, h: number): string {
  const col = cx < w / 3 ? "left" : cx > (2 * w) / 3 ? "right" : "middle";
  const row = cy < h / 3 ? "upper" : cy > (2 * h) / 3 ? "lower" : "middle";
  if (row === "middle" && col === "middle") return "in the middle";
  if (row === "middle") return `middle ${col}`;
  if (col === "middle") return `${row} middle`;
  return `${row} ${col}`;
}

function shapeName(p: Part): string {
  const bw = p.x1 - p.x0 + 1, bh = p.y1 - p.y0 + 1;
  const fill = p.area / (bw * bh);
  const aspect = bw / bh;
  if (fill < 0.3) return aspect > 2.2 ? "a thin flat stroke" : aspect < 0.45 ? "a thin tall stroke" : "an outline or thin strokes";
  if (fill >= 0.88) return aspect > 1.6 ? "a solid wide bar" : aspect < 0.62 ? "a solid tall bar" : "a solid block";
  if (fill >= 0.7 && aspect > 0.75 && aspect < 1.33) return "round";
  return aspect > 1.6 ? "wide" : aspect < 0.62 ? "tall" : "a compact shape";
}

/** The parts, in words, for the model that plans the motion. */
export function describeParts(a: Analysis): string {
  if (!a.parts.length) {
    return a.bg.kind === "busy"
      ? "It is a full picture (a scene or photo): no separate parts were found, so only `all` can move."
      : "No separate parts were found: only `all` can move.";
  }
  const lines = a.parts.map((p) => {
    const bw = Math.round(((p.x1 - p.x0 + 1) / a.w) * 100), bh = Math.round(((p.y1 - p.y0 + 1) / a.h) * 100);
    return `${p.n}. ${placeName(p.cx, p.cy, a.w, a.h)}, ${bw}% wide × ${bh}% tall, ${colourName(p.r, p.g, p.b)}, ${shapeName(p)}`;
  });
  if (a.ring) lines.push(`Parts 1–${a.parts.length} sit on a ring around one middle (like a loading spinner).`);
  if (a.pair) lines.push(`Parts ${a.pair[0]} and ${a.pair[1]} are a matching pair side by side (like two eyes).`);
  return lines.join("\n");
}

// ── The plan ─────────────────────────────────────────────────────────

export const VERBS = [
  "blink", "pulse", "beat", "bob", "sway", "shake", "tremble", "spin", "tilt", "wiggle",
  "fall", "rise", "flicker", "glow", "fade", "pop", "bounce", "look", "zoom", "twinkle", "talk",
] as const;
export type Verb = (typeof VERBS)[number];

const ALIASES: Record<string, Verb> = {
  wink: "blink", heartbeat: "beat", throb: "pulse", breathe: "pulse", grow: "pulse", float: "bob", hover: "bob", nod: "bob",
  jiggle: "wiggle", waggle: "wiggle", wobble: "tilt", rock: "tilt", swing: "tilt", lean: "tilt", rotate: "spin", turn: "spin",
  drip: "fall", drop: "fall", tear: "fall", tears: "fall", cry: "fall", steam: "rise", sparkle: "twinkle", shimmer: "twinkle",
  burn: "flicker", flame: "flicker", flash: "glow", light: "glow", shine: "glow", jitter: "tremble", shiver: "tremble",
  vibrate: "tremble", quiver: "tremble", quake: "shake", jump: "bounce", hop: "bounce", glance: "look", peek: "look",
  sweat: "fall", blinks: "blink", pulses: "pulse", spins: "spin", bobs: "bob", shakes: "shake",
  // A mouth that opens and closes (owner's icon, 2026-12-01: the talking face must look like it speaks).
  talks: "talk", speak: "talk", speaks: "talk", chatter: "talk", yap: "talk", lipsync: "talk", "lip-sync": "talk",
  mouth: "talk", sing: "talk", sings: "talk",
};

export type Direction = "up" | "down" | "left" | "right" | "up-left" | "up-right" | "down-left" | "down-right";

export interface Motion {
  verb: Verb;
  /** "all" moves the whole picture together; numbers are parts. */
  targets: "all" | number[];
  /** Size of the move: a fraction of the picture (or of the part's own size for scaling), or degrees for turning. */
  amount?: number;
  /** When in the loop, 0..1. */
  from: number;
  to: number;
  /** How many times inside that time. */
  times?: number;
  /** Each part a little after the one before. */
  stagger: boolean;
  /** The listed parts move as one, around their common middle. */
  together: boolean;
  dir?: Direction;
  /** spin: the other way round. */
  back?: boolean;
}

export type Role = "animate" | "stage" | "skip";

export interface Plan {
  /** What the picture shows, in the planner's words. */
  see: string;
  /** One sentence for the person: what the animation does. */
  say: string;
  role: Role;
  why?: string;
  frames: number;
  fps: number;
  background?: "black" | "white" | "clear" | { r: number; g: number; b: number };
  motions: Motion[];
  /** Lines that could not be used, and why (for tests and logs, never shown as an error). */
  dropped: string[];
  /** Where the plan came from. */
  by: "model" | "parts";
}

export const FRAMES_MIN = 8, FRAMES_MAX = 48, FPS_MIN = 6, FPS_MAX = 30, MOTIONS_MAX = 24;

const DEFAULT_WINDOW: Partial<Record<Verb, [number, number]>> = {
  blink: [0.58, 0.72],
  pop: [0, 0.4],
  look: [0.12, 0.88],
};

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Read a plan written by the model. Forgiving about form (bullets, code fences, capitals,
 * "parts 1 and 2"), strict about meaning: unknown verbs and parts that don't exist are
 * dropped and listed, numbers are kept in safe ranges.
 */
export function parsePlan(text: string, partCount: number): Plan {
  const plan: Plan = { see: "", say: "", role: "animate", frames: 24, fps: 12, motions: [], dropped: [], by: "model" };
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  for (let raw of lines) {
    raw = raw.replace(/^\s*(?:```\w*|[-*•>]+|\d+[.)])\s*/, "").replace(/`/g, "").trim();
    if (!raw || /^```/.test(raw)) continue;
    const m = /^([A-Za-z][\w-]*)\s*:?\s*(.*)$/.exec(raw);
    if (!m) { plan.dropped.push(raw); continue; }
    const word = m[1]!.toLowerCase();
    const rest = m[2]!.trim();
    if (word === "see") { if (!plan.see) plan.see = rest.slice(0, 240); continue; }
    if (word === "say") { if (!plan.say) plan.say = rest.slice(0, 240); continue; }
    if (word === "skip") { plan.role = "skip"; plan.why = rest.slice(0, 240); continue; }
    if (word === "role") {
      const r = rest.toLowerCase();
      if (/\b(stage|holder|backdrop|frame|container|blank|head|screen|face holder)\b/.test(r)) plan.role = "stage";
      else if (/\bskip\b/.test(r)) plan.role = "skip";
      else plan.role = plan.role === "skip" ? "skip" : "animate";
      continue;
    }
    if (word === "frames") { const v = parseInt(rest, 10); if (Number.isFinite(v)) plan.frames = clampNum(v, FRAMES_MIN, FRAMES_MAX); continue; }
    if (word === "fps") { const v = parseInt(rest, 10); if (Number.isFinite(v)) plan.fps = clampNum(v, FPS_MIN, FPS_MAX); continue; }
    if (word === "background" || word === "bg") {
      const b = parseBackground(rest);
      if (b) plan.background = b; else plan.dropped.push(raw);
      continue;
    }
    const verb: Verb | undefined = (VERBS as readonly string[]).includes(word) ? (word as Verb) : ALIASES[word];
    if (!verb) { plan.dropped.push(raw); continue; }
    if (plan.motions.length >= MOTIONS_MAX) { plan.dropped.push(raw); continue; }
    const motion = parseMotion(verb, rest, partCount, plan.dropped, raw);
    if (motion) plan.motions.push(motion);
  }
  return plan;
}

function parseBackground(s: string): Plan["background"] | null {
  const t = s.trim().toLowerCase();
  if (/^(black|dark)\b/.test(t)) return "black";
  if (/^(white|light)\b/.test(t)) return "white";
  if (/^(clear|transparent|none|see-?through)\b/.test(t)) return "clear";
  const hex = /^#?([0-9a-f]{6})\b/.exec(t);
  if (hex) {
    const v = parseInt(hex[1]!, 16);
    return { r: ((v >> 16) & 255) / 255, g: ((v >> 8) & 255) / 255, b: (v & 255) / 255 };
  }
  return null;
}

const DIRS: Array<[RegExp, Direction]> = [
  [/\b(?:up[- ]?left|upper[- ]?left|top[- ]?left|left[- ]?up)\b/, "up-left"],
  [/\b(?:up[- ]?right|upper[- ]?right|top[- ]?right|right[- ]?up)\b/, "up-right"],
  [/\b(?:down[- ]?left|lower[- ]?left|bottom[- ]?left)\b/, "down-left"],
  [/\b(?:down[- ]?right|lower[- ]?right|bottom[- ]?right)\b/, "down-right"],
  [/\b(?:up|upward|upwards|top)\b/, "up"],
  [/\b(?:down|downward|downwards|bottom)\b/, "down"],
  [/\b(?:left|leftward)\b/, "left"],
  [/\b(?:right|rightward)\b/, "right"],
];

function parseMotion(verb: Verb, rest: string, partCount: number, dropped: string[], raw: string): Motion | null {
  let s = " " + rest.toLowerCase().replace(/[,;]/g, " ") + " ";
  const motion: Motion = { verb, targets: [], from: 0, to: 1, stagger: false, together: false };
  const win = DEFAULT_WINDOW[verb];
  if (win) { motion.from = win[0]; motion.to = win[1]; }
  // When: "at 40%-60%", "from 40% to 60%", "between 40 and 60%".
  const when = /\b(?:at|from|between|during)\s+(\d{1,3})\s*%?\s*(?:-|–|to|and|until)\s*(\d{1,3})\s*%/.exec(s);
  if (when) {
    const a = clampNum(Number(when[1]) / 100, 0, 1), b = clampNum(Number(when[2]) / 100, 0, 1);
    if (b - a >= 0.05) { motion.from = a; motion.to = b; }
    s = s.replace(when[0], " ");
  }
  // How many times: "times 3", "3 times", "x3", "twice". "times <n>" is read first: in
  // "talk 3 times 4" the 3 is the part and the 4 is how many times (the plan language's order).
  const times = /\btimes\s+(\d{1,2})\b/.exec(s) ?? /\b(\d{1,2})\s*(?:times|x)\b|\bx\s*(\d{1,2})\b/.exec(s);
  if (times) { motion.times = clampNum(Number(times[1] ?? times[2] ?? times[3]), 1, 12); s = s.replace(times[0], " "); }
  else if (/\btwice\b/.test(s)) { motion.times = 2; s = s.replace(/\btwice\b/, " "); }
  else if (/\bthrice\b/.test(s)) { motion.times = 3; s = s.replace(/\bthrice\b/, " "); }
  // How much: "12%", "15°", "15 degrees", "15 deg".
  const deg = /(-?\d{1,3}(?:\.\d+)?)\s*(?:°|deg(?:rees?)?\b)/.exec(s);
  const pct = /(-?\d{1,3}(?:\.\d+)?)\s*%/.exec(s);
  if (deg) { motion.amount = Number(deg[1]); s = s.replace(deg[0], " "); }
  else if (pct) { motion.amount = Number(pct[1]) / 100; s = s.replace(pct[0], " "); }
  if (/\b(?:stagger(?:ed)?|one after another|in turn|one by one)\b/.test(s)) motion.stagger = true;
  if (/\b(?:together|as one|as a group|as a ring)\b/.test(s)) motion.together = true;
  if (verb === "spin" && /\b(?:back(?:wards?)?|counter-?clockwise|anti-?clockwise|ccw)\b/.test(s)) motion.back = true;
  if (verb === "look") {
    for (const [re, dir] of DIRS) if (re.test(s)) { motion.dir = dir; break; }
    if (!motion.dir) motion.dir = "up";
  }
  // What moves: "all", or parts ("1 2", "1-3", "parts 1 and 2").
  if (/\b(?:all|everything|whole|picture|face|image|entire)\b/.test(s)) motion.targets = "all";
  else {
    const nums: number[] = [];
    for (const r of s.matchAll(/\b(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\b/g)) {
      const a = Number(r[1]), b = Number(r[2]);
      for (let k = Math.min(a, b); k <= Math.max(a, b) && nums.length < 32; k++) nums.push(k);
      s = s.replace(r[0], " ");
    }
    for (const r of s.matchAll(/\b(\d{1,2})\b/g)) nums.push(Number(r[1]));
    const good = [...new Set(nums.filter((k) => k >= 1 && k <= partCount))];
    const bad = nums.filter((k) => k < 1 || k > partCount);
    if (bad.length) dropped.push(`${raw} (no part ${[...new Set(bad)].join(", ")})`);
    if (good.length) motion.targets = good;
    else if (nums.length) return null;   // only parts that don't exist: nothing to move
    else motion.targets = "all";
  }
  return motion;
}

/** Talking words: "make it talk", "as if speaking", "the mouth opens and closes", "lip-sync". */
export const TALK_WORDS =
  /\b(?:(?:make|have|let) (?:it|them|him|her|the (?:face|mouth|bot|robot|smile)) (?:talk|speak|chatter|sing)|(?:it|they|he|she) (?:talks|speaks|sings)|lip[- ]?sync\w*|mouth (?:opens?|opening|moves?|moving)|(?:opens?|opening) and (?:closes?|closing)|(?:as if|like) (?:it(?:'s| is) |they(?:'re| are) )?(?:speaking|talking|singing|saying something))\b/;

/**
 * The mouth: with a pair of eyes, the widest part below them; without, the lowest part that
 * is wider than tall (a line or a curve). Null when nothing looks like one.
 */
export function mouthPart(a: Analysis): number | null {
  const eyes = a.pair ? new Set<number>(a.pair) : new Set<number>();
  const eyeY = a.pair ? Math.max(...a.parts.filter((p) => eyes.has(p.n)).map((p) => p.cy)) : -Infinity;
  const below = a.parts.filter((p) => !eyes.has(p.n) && p.cy > eyeY + (a.pair ? 0.03 * a.h : 0));
  const wide = below.filter((p) => p.x1 - p.x0 >= (p.y1 - p.y0) * 0.9);
  const pool = a.pair ? below : wide;
  if (!pool.length) return null;
  const best = a.pair
    ? pool.slice().sort((x, y) => (y.x1 - y.x0) - (x.x1 - x.x0))[0]!
    : pool.slice().sort((x, y) => y.cy - x.cy)[0]!;
  return best.n;
}

/**
 * Motions the person named in their own words ("make it look up and to the right", "make them
 * spin"), for when no model plans the picture (Lockdown, a look that failed or came too late):
 * what they asked for still happens. Eye words go to the pair of eyes when there is one.
 */
export function wordsPlan(message: string, a: Analysis): Motion[] {
  const t = String(message || "").toLowerCase();
  const out: Motion[] = [];
  const m = (verb: Verb, targets: Motion["targets"], extra: Partial<Motion> = {}): Motion => {
    const win = DEFAULT_WINDOW[verb] ?? [0, 1];
    return { verb, targets, from: win[0], to: win[1], stagger: false, together: false, ...extra };
  };
  const eyes: Motion["targets"] = a.pair ? [a.pair[0], a.pair[1]] : "all";
  const look = /\blook(?:s|ing)?\s+(?:(?:up|down)(?:\s+and(?:\s+to\s+the)?\s+(?:left|right))?|(?:to\s+the\s+)?(?:left|right)|up-?(?:left|right)|down-?(?:left|right))\b/.exec(t);
  if (look) {
    const w = look[0];
    const v = /\bup\b|up-/.test(w) ? "up" : /\bdown\b|down-/.test(w) ? "down" : "";
    const h = /left/.test(w) ? "left" : /right/.test(w) ? "right" : "";
    out.push(m("look", a.pair ? eyes : "all", { dir: (v && h ? `${v}-${h}` : v || h) as Direction, amount: 0.06 }));
  }
  if (TALK_WORDS.test(t)) { const mouth = mouthPart(a); out.push(m("talk", mouth ? [mouth] : "all", mouth ? {} : { amount: 0.06 })); }
  if (/\bwink/.test(t) && a.pair) out.push(m("blink", [a.pair[1]]));
  else if (/\bblink/.test(t)) out.push(m("blink", eyes));
  if (/\b(?:spin|spinning|rotat\w*|turn(?:s|ing)? (?:a)?round|whirl)/.test(t)) out.push(m("spin", "all"));
  if (/\b(?:bounc\w*|hop(?:s|ping)?|jump(?:s|ing|y)?)\b/.test(t)) out.push(m("bounce", "all"));
  if (/\b(?:shak\w*|rattl\w*)/.test(t)) out.push(m("shake", "all"));
  if (/\b(?:trembl\w*|shiver\w*|jitter\w*|quiver\w*)/.test(t)) out.push(m("tremble", "all"));
  if (/\b(?:heart ?beat\w*|beat(?:s|ing)?)\b/.test(t)) out.push(m("beat", "all"));
  else if (/\b(?:puls\w*|throb\w*|breath\w*)/.test(t)) out.push(m("pulse", "all", { times: 1 }));
  if (/\b(?:wiggl\w*|jiggl\w*|wobbl\w*|waggl\w*)/.test(t)) out.push(m("wiggle", "all"));
  if (/\b(?:glow\w*|shin(?:e|ing)|light(?:s|ing)? up)/.test(t)) out.push(m("glow", "all"));
  if (/\b(?:flicker\w*|flam\w*|burn\w*)/.test(t)) out.push(m("flicker", "all"));
  if (/\b(?:twinkl\w*|sparkl\w*|shimmer\w*)/.test(t)) out.push(m("twinkle", "all"));
  if (/\b(?:float\w*|bob(?:s|bing)?|hover\w*)\b/.test(t)) out.push(m("bob", "all"));
  if (/\b(?:sway(?:s|ing)?|rock(?:s|ing)?)\b/.test(t)) out.push(m("tilt", "all"));
  if (/\bzoom\w*/.test(t)) out.push(m("zoom", "all"));
  return out.slice(0, 6);
}

/**
 * A plan from the parts alone: eyes blink, a ring spins, anything else breathes — or, when the
 * person named the motion, what they named.
 */
export function fallbackPlan(a: Analysis, message = ""): Plan {
  const plan: Plan = { see: "", say: "", role: "animate", frames: 24, fps: 12, motions: [], dropped: [], by: "parts" };
  const m = (verb: Verb, targets: Motion["targets"], extra: Partial<Motion> = {}): Motion => {
    const win = DEFAULT_WINDOW[verb] ?? [0, 1];
    return { verb, targets, from: win[0], to: win[1], stagger: false, together: false, ...extra };
  };
  const asked = wordsPlan(message, a);
  if (asked.length) {
    plan.motions.push(...asked);
    const said: Partial<Record<Verb, string>> = { tilt: "sways", zoom: "slowly zooms", bob: "bobs", blink: "blinks" };
    const words = asked.map((x) => x.verb === "look"
      ? `looks ${String(x.dir ?? "up").replace("-", " and to the ")}`
      : said[x.verb] ?? `${x.verb.replace(/e$/, "")}${x.verb.endsWith("e") ? "es" : "s"}`);
    plan.say = `It ${[...new Set(words)].join(" and ")}, as asked.`;
    return plan;
  }
  if (a.ring) {
    plan.motions.push(m("spin", "all"));
    plan.say = "It spins round like a loading spinner.";
  } else if (a.pair) {
    plan.motions.push(m("blink", [a.pair[0], a.pair[1]]), m("bob", "all", { amount: 0.02 }));
    plan.say = "The eyes blink while the face bobs gently.";
  } else if (a.parts.length) {
    plan.motions.push(m("pulse", "all", { amount: 0.06, times: 1 }), m("bob", "all", { amount: 0.02 }));
    plan.say = "It gently pulses and bobs.";
  } else {
    plan.motions.push(m("zoom", "all", { amount: 0.06 }));
    plan.say = "It slowly breathes in and out.";
  }
  return plan;
}

// ── Moving ────────────────────────────────────────────────────────────

/** One frame's change to one layer, before it is turned into a matrix. */
interface Pose {
  dx: number; dy: number;      // fractions of the picture's width and height
  sx: number; sy: number;
  rot: number;                 // radians
  alpha: number;
  bright: number;
  /** Where scaling and turning happen around: the middle, the bottom (flames, a hop) or the top (a mouth opening). */
  anchor: "middle" | "bottom" | "top";
}

const REST: Pose = { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, alpha: 1, bright: 1, anchor: "middle" };

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const smooth = (a: number, b: number, t: number) => { const x = clampNum((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
/** Up and back down inside 0..1, smoothly: 0 → 1 → 0. */
const bump = (u: number) => (u <= 0 || u >= 1 ? 0 : u < 0.5 ? ease(u * 2) : ease((1 - u) * 2));
const frac = (v: number) => v - Math.floor(v);

/** The same "random" number for the same frame and part, every time (-1..1). */
function noise(i: number, k: number, salt: number): number {
  let x = (i * 374761393 + k * 668265263 + salt * 2147483647) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return ((x >>> 0) / 4294967295) * 2 - 1;
}

const DIR_VECTOR: Record<Direction, [number, number]> = {
  up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0],
  "up-left": [-0.71, -0.71], "up-right": [0.71, -0.71], "down-left": [-0.71, 0.71], "down-right": [0.71, 0.71],
};

/** One motion's pose at loop time t (0..1) for the k-th of n things it moves, on frame i. */
export function poseAt(m: Motion, t: number, k: number, n: number, i: number): Pose {
  const p: Pose = { ...REST };
  if (m.stagger && n > 1) t = frac(t + k / n);
  if (t < m.from || t >= m.to) return p;
  const u = (t - m.from) / Math.max(1e-6, m.to - m.from);
  const times = m.times ?? 1;
  const a = m.amount;
  switch (m.verb) {
    case "blink": {
      const b = bump(frac(u * times));
      p.sy = 1 - 0.9 * b; p.sx = 1 + 0.06 * b;
      break;
    }
    case "pulse": {
      const s = Math.sin(Math.PI * u * (m.times ?? 2)) ** 2;
      p.sx = p.sy = 1 + (a ?? 0.1) * s;
      break;
    }
    case "beat": {
      const q = frac(u * (m.times ?? 2));
      const s = bump(q / 0.16) + 0.65 * bump((q - 0.22) / 0.16);
      p.sx = p.sy = 1 + (a ?? 0.14) * s;
      break;
    }
    case "bob": p.dy = -(a ?? 0.03) * Math.sin(2 * Math.PI * u * times); break;
    case "sway": p.dx = (a ?? 0.03) * Math.sin(2 * Math.PI * u * times); break;
    case "shake": {
      const f = m.times ?? 8;
      p.dx = (a ?? 0.018) * (0.75 * Math.sin(2 * Math.PI * u * f) + 0.25 * Math.sin(2 * Math.PI * u * f * 3));
      break;
    }
    case "tremble": {
      const s = a ?? 0.008;
      p.dx = s * noise(i, k, 1); p.dy = s * noise(i, k, 2);
      break;
    }
    case "spin": {
      const turns = Math.max(1, Math.round(times));
      p.rot = (m.back ? -1 : 1) * 2 * Math.PI * turns * u;
      break;
    }
    case "tilt": p.rot = (((a ?? 10) * Math.PI) / 180) * Math.sin(2 * Math.PI * u * times); break;
    case "wiggle": p.rot = (((a ?? 8) * Math.PI) / 180) * Math.sin(2 * Math.PI * u * (m.times ?? 4)); break;
    case "fall":
    case "rise": {
      const q = frac(u * times);
      const go = m.verb === "fall" ? q * q : 1 - (1 - q) * (1 - q);
      p.dy = (m.verb === "fall" ? 1 : -1) * (a ?? 0.2) * go;
      p.alpha = smooth(0, 0.12, q) * (1 - smooth(0.72, 1, q));
      if (m.verb === "rise") p.sx = p.sy = 1 + 0.15 * q;
      break;
    }
    case "flicker": {
      const s = a ?? 0.3;
      p.bright = 1 + s * noise(i, k, 3);
      p.sy = 1 + 0.35 * s * noise(i, k, 4);
      p.sx = 1 + 0.12 * s * noise(i, k, 5);
      p.anchor = "bottom";
      break;
    }
    case "glow": {
      const s = Math.sin(Math.PI * u * times) ** 2;
      p.bright = 1 + (a ?? 0.5) * s;
      p.sx = p.sy = 1 + 0.04 * s;
      break;
    }
    case "fade": p.alpha = 1 - clampNum(a ?? 0.7, 0, 1) * Math.sin(Math.PI * u * times) ** 2; break;
    case "pop": {
      // A quick boing: up past full size, a small wobble, settled.
      const s = Math.sin(Math.PI * u * 2.5) * Math.exp(-4 * u) * (1 - u);
      p.sx = p.sy = 1 + (a ?? 0.3) * s;
      break;
    }
    case "bounce": {
      const hgt = Math.abs(Math.sin(Math.PI * u * (m.times ?? 2)));
      const contact = (1 - hgt) ** 6;
      p.dy = -(a ?? 0.05) * hgt;
      p.sy = 1 - 0.15 * contact + 0.06 * hgt;
      p.sx = 1 + 0.12 * contact - 0.03 * hgt;
      p.anchor = "bottom";
      break;
    }
    case "look": {
      const g = u < 0.3 ? ease(u / 0.3) : u > 0.7 ? ease((1 - u) / 0.3) : 1;
      const [vx, vy] = DIR_VECTOR[m.dir ?? "up"];
      p.dx = (a ?? 0.05) * g * vx; p.dy = (a ?? 0.05) * g * vy;
      break;
    }
    case "zoom": {
      const s = Math.sin(Math.PI * u * times) ** 2;
      p.sx = p.sy = 1 + (a ?? 0.08) * s;
      break;
    }
    case "twinkle": {
      const s = Math.sin(Math.PI * u * times) ** 2;
      p.sx = p.sy = 1 + (a ?? 0.18) * s;
      p.bright = 1 + 1.2 * (a ?? 0.18) * s;
      break;
    }
    case "talk": {
      // A mouth that opens and closes like speech: a few syllables a loop, not all the same
      // size, hanging from its top edge (the lips' corners stay, the mouth opens downwards).
      // Closed at both ends of its time, so the loop never jumps.
      const syllables = Math.max(1, Math.round(m.times ?? 4));
      const open = Math.abs(Math.sin(Math.PI * u * syllables)) * (0.55 + 0.45 * Math.sin(Math.PI * u * (syllables + 1) * 0.5) ** 2);
      p.sy = 1 + (a ?? 0.7) * open;
      p.sx = 1 - 0.08 * open;
      p.anchor = "top";
      break;
    }
  }
  return p;
}

function combine(into: Pose, p: Pose): void {
  into.dx += p.dx; into.dy += p.dy;
  into.sx *= p.sx; into.sy *= p.sy;
  into.rot += p.rot;
  into.alpha *= p.alpha; into.bright *= p.bright;
  if (p.anchor === "bottom") into.anchor = "bottom";
  else if (p.anchor === "top" && into.anchor === "middle") into.anchor = "top";
}

/** 2×3 affine: [a c e; b d f] maps (x, y) to (a x + c y + e, b x + d y + f). */
type Affine = [number, number, number, number, number, number];
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

function poseMatrix(p: Pose, ax: number, ay: number, w: number, h: number): Affine {
  const cos = Math.cos(p.rot), sin = Math.sin(p.rot);
  // T(anchor + d) · R · S · T(-anchor)
  const a = cos * p.sx, b = sin * p.sx, c = -sin * p.sy, d = cos * p.sy;
  const tx = ax + p.dx * w, ty = ay + p.dy * h;
  return [a, b, c, d, tx - (a * ax + c * ay), ty - (b * ax + d * ay)];
}

function mul(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function invert(m: Affine): Affine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-6) return null;
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/** A piece of the picture that moves as one: its pixels, cut to their box. */
interface Layer {
  part: number;           // 0 = the still rest (and the background, when it has one)
  x0: number; y0: number;
  r: Raster;
  /** Sample past its edges as its edge colour (a photo or a solid background moving). */
  clamp: boolean;
  cx: number; cy: number; bottom: number;
}

/**
 * The plain background's own pixels: the ones of its colour, not in any part, that reach the
 * picture's edge. A detail of the same colour inside the drawing (white eyes on a character on
 * white) is not reached, so it stays. Colour alone cannot separate a matching foreground
 * that opens onto an edge, or identify a photo's plain frame as background. In those cases
 * keep the original rather than silently erase it (BZ071).
 */
export function backgroundMask(src: Raster, a: Analysis): Uint8Array | null {
  if (a.bg.kind !== "solid") return null;
  const { w, h } = a;
  const bg = a.bg;
  const distance = (i: number, j: number) => {
    const al = src.d[i * 4 + 3]! || 1, bl = src.d[j * 4 + 3]! || 1;
    return Math.max(Math.abs(src.d[i * 4]! / al - src.d[j * 4]! / bl),
      Math.abs(src.d[i * 4 + 1]! / al - src.d[j * 4 + 1]! / bl),
      Math.abs(src.d[i * 4 + 2]! / al - src.d[j * 4 + 2]! / bl));
  };
  const matches = (i: number) => {
    const k = i * 4, al = src.d[k + 3]!;
    return al < 0.5 || Math.max(Math.abs(src.d[k]! / al - bg.r), Math.abs(src.d[k + 1]! / al - bg.g), Math.abs(src.d[k + 2]! / al - bg.b)) < 0.1;
  };
  const like = (i: number) => {
    if (a.owner[i]) return false;
    const k = i * 4, al = src.d[k + 3]!;
    if (al < 0.5) return false;
    return Math.max(Math.abs(src.d[k]! / al - bg.r), Math.abs(src.d[k + 1]! / al - bg.g), Math.abs(src.d[k + 2]! / al - bg.b)) < 0.1;
  };
  const mask = new Uint8Array(w * h);
  const stack: number[] = [];
  const edge: number[] = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) edge.push(y * w, y * w + w - 1);
  // An outline reaching any edge can enclose matching foreground open to that edge.
  if (edge.some((i) => !matches(i))) return null;
  stack.push(...edge);
  while (stack.length) {
    const i = stack.pop()!;
    if (mask[i] || !like(i)) continue;
    mask[i] = 1;
    const x = i % w;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (i >= w) stack.push(i - w);
    if (i < w * (h - 1)) stack.push(i + w);
  }
  // A uniform border is not evidence that a textured picture is a cutout. Count coarse
  // colours and two-axis texture only in what would remain, so flat drawings and their
  // antialiased outlines still work. This is deliberately conservative, not segmentation.
  const colours = new Set<number>();
  let foreground = 0, textured = 0;
  for (let i = 0; i < w * h; i++) {
    const al = src.d[i * 4 + 3]!;
    if (mask[i] || al < 0.5) continue;
    foreground++;
    const channel = (c: number) => Math.min(15, Math.floor(src.d[i * 4 + c]! / al * 15));
    colours.add((channel(0) << 8) | (channel(1) << 4) | channel(2));
    if (colours.size > 128) return null;
    if (i % w < w - 1 && i < w * (h - 1) && !mask[i + 1] && !mask[i + w]
      && distance(i, i + 1) > 0.12 && distance(i, i + w) > 0.12) textured++;
  }
  if (foreground && textured / foreground > 0.2) return null;
  return mask;
}

function cutLayers(src: Raster, a: Analysis, out: Uint8Array | null = null): Layer[] {
  const { w, h } = a;
  const layers: Layer[] = [];
  const box = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < w * h; i++) {
    const o = a.owner[i]!;
    if (!o) continue;
    const x = i % w, y = (i - x) / w;
    const b = box.get(o);
    if (!b) box.set(o, [x, y, x, y]);
    else { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; }
  }
  // The rest: everything no part owns. A solid background is filled in where parts were,
  // so a part that moves leaves background behind, not a hole. Asked to be see-through, the
  // background that reaches the edge is left out instead (soft where it meets the drawing),
  // and a moving part leaves see-through behind.
  const rest = new Float32Array(w * h * 4);
  const solid = a.bg.kind === "solid" ? a.bg : null;
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    if (!a.owner[i]) {
      if (out && out[i]) continue;
      let keep = 1;
      if (out && solid) {
        const x = i % w;
        const edge = (x > 0 && out[i - 1]) || (x < w - 1 && out[i + 1]) || (i >= w && out[i - w]) || (i < w * (h - 1) && out[i + w]);
        if (edge) {
          const al = src.d[k + 3]! || 1;
          const dist = Math.max(Math.abs(src.d[k]! / al - solid.r), Math.abs(src.d[k + 1]! / al - solid.g), Math.abs(src.d[k + 2]! / al - solid.b));
          keep = clampNum((dist - 0.05) / 0.12, 0, 1);
        }
      }
      rest[k] = src.d[k]! * keep; rest[k + 1] = src.d[k + 1]! * keep; rest[k + 2] = src.d[k + 2]! * keep; rest[k + 3] = src.d[k + 3]! * keep;
    }
    else if (solid && !out) { rest[k] = solid.r; rest[k + 1] = solid.g; rest[k + 2] = solid.b; rest[k + 3] = 1; }
  }
  if (a.bg.kind !== "clear") layers.push({ part: 0, x0: 0, y0: 0, r: { w, h, d: rest }, clamp: !out, cx: w / 2, cy: h / 2, bottom: h });
  else {
    // See-through: only the box that holds anything still is kept (often nothing at all).
    let rx0 = w, ry0 = h, rx1 = -1, ry1 = -1;
    for (let i = 0; i < w * h; i++) {
      if (rest[i * 4 + 3]! <= 0.002) continue;
      const x = i % w, y = (i - x) / w;
      if (x < rx0) rx0 = x; if (x > rx1) rx1 = x; if (y < ry0) ry0 = y; if (y > ry1) ry1 = y;
    }
    if (rx1 >= 0) {
      const lw = rx1 - rx0 + 1, lh = ry1 - ry0 + 1;
      const d = new Float32Array(lw * lh * 4);
      for (let y = 0; y < lh; y++) d.set(rest.subarray(((ry0 + y) * w + rx0) * 4, ((ry0 + y) * w + rx0 + lw) * 4), y * lw * 4);
      layers.push({ part: 0, x0: rx0, y0: ry0, r: { w: lw, h: lh, d }, clamp: false, cx: w / 2, cy: h / 2, bottom: ry1 + 1 });
    }
  }
  for (const p of a.parts) {
    const b = box.get(p.n);
    if (!b) continue;
    const lw = b[2] - b[0] + 1, lh = b[3] - b[1] + 1;
    const d = new Float32Array(lw * lh * 4);
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
      const i = (b[1] + y) * w + (b[0] + x);
      if (a.owner[i] !== p.n) continue;
      const k = i * 4, o = (y * lw + x) * 4;
      d[o] = src.d[k]!; d[o + 1] = src.d[k + 1]!; d[o + 2] = src.d[k + 2]!; d[o + 3] = src.d[k + 3]!;
    }
    layers.push({ part: p.n, x0: b[0], y0: b[1], r: { w: lw, h: lh, d }, clamp: false, cx: p.cx, cy: p.cy, bottom: p.y1 + 1 });
  }
  return layers;
}

/** Draw one layer through matrix m (layer space → picture space) onto `out`. */
function drawLayer(out: Raster, L: Layer, m: Affine, alpha: number, bright: number): void {
  if (alpha <= 0.001) return;
  // Layer pixel (lx, ly) sits at picture (L.x0 + lx, L.y0 + ly): fold that offset in.
  const place = mul(m, [1, 0, 0, 1, L.x0, L.y0]);
  const inv = invert(place);
  if (!inv) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (L.clamp) { x0 = 0; y0 = 0; x1 = out.w; y1 = out.h; }
  else {
    for (const [cx, cy] of [[0, 0], [L.r.w, 0], [0, L.r.h], [L.r.w, L.r.h]] as const) {
      const X = place[0] * cx + place[2] * cy + place[4], Y = place[1] * cx + place[3] * cy + place[5];
      x0 = Math.min(x0, X); y0 = Math.min(y0, Y); x1 = Math.max(x1, X); y1 = Math.max(y1, Y);
    }
  }
  const xa = Math.max(0, Math.floor(x0) - 1), xb = Math.min(out.w, Math.ceil(x1) + 1);
  const ya = Math.max(0, Math.floor(y0) - 1), yb = Math.min(out.h, Math.ceil(y1) + 1);
  const px = new Float32Array(4);
  for (let y = ya; y < yb; y++) {
    for (let x = xa; x < xb; x++) {
      const X = x + 0.5, Y = y + 0.5;
      const u = inv[0] * X + inv[2] * Y + inv[4] - 0.5, v = inv[1] * X + inv[3] * Y + inv[5] - 0.5;
      if (!L.clamp && (u < -1 || v < -1 || u > L.r.w || v > L.r.h)) continue;
      sample(L.r, u, v, px, 0, L.clamp);
      const sa = px[3]! * alpha;
      if (sa <= 0.0005) continue;
      const k = (y * out.w + x) * 4, keep = 1 - sa;
      out.d[k] = Math.min(1, px[0]! * alpha * bright + out.d[k]! * keep);
      out.d[k + 1] = Math.min(1, px[1]! * alpha * bright + out.d[k + 1]! * keep);
      out.d[k + 2] = Math.min(1, px[2]! * alpha * bright + out.d[k + 2]! * keep);
      out.d[k + 3] = Math.min(1, sa + out.d[k + 3]! * keep);
    }
  }
}

export interface Prepared {
  w: number;
  h: number;
  analysis: Analysis;
  layers: Layer[];
  /** An opaque source was kept because colour removal could erase foreground or a border. */
  clearRefused: boolean;
}

export function prepare(src: Raster, opts: { clear?: boolean } = {}): Prepared {
  const analysis = analyze(src);
  const mask = opts.clear ? backgroundMask(src, analysis) : null;
  const clearRefused = Boolean(opts.clear) && analysis.bg.kind !== "clear" && !mask;
  return { w: src.w, h: src.h, analysis, layers: cutLayers(src, analysis, mask), clearRefused };
}

/** Frame i of the loop: premultiplied, see-through where nothing is drawn. */
export function renderFrame(p: Prepared, plan: Plan, i: number): Raster {
  const { w, h } = p;
  const out: Raster = { w, h, d: new Float32Array(w * h * 4) };
  const t = i / plan.frames;
  // The whole picture's own movement, around its middle.
  const whole: Pose = { ...REST };
  for (const m of plan.motions) if (m.targets === "all") combine(whole, poseAt(m, t, 0, 1, i));
  const a = p.analysis;
  const wholeM = poseMatrix(whole, a.mx,
    whole.anchor === "bottom" ? Math.max(...p.layers.map((L) => L.bottom))
      : whole.anchor === "top" ? Math.min(...p.layers.map((L) => L.y0))
        : a.my, w, h);
  // Each part's own movement, around its own middle (or the group's, "together").
  const own = new Map<number, Pose>();
  const anchorOf = new Map<number, [number, number]>();
  for (const m of plan.motions) {
    if (m.targets === "all") continue;
    const list = m.targets;
    let gx = 0, gy = 0, gb = 0, gt = Infinity;
    if (m.together) {
      const ps = p.layers.filter((L) => list.includes(L.part));
      for (const L of ps) { gx += L.cx; gy += L.cy; gb = Math.max(gb, L.bottom); gt = Math.min(gt, L.y0); }
      gx /= Math.max(1, ps.length); gy /= Math.max(1, ps.length);
    }
    list.forEach((n, k) => {
      const pose = poseAt(m, t, m.together ? 0 : k, m.together ? 1 : list.length, i);
      const was = own.get(n) ?? { ...REST };
      combine(was, pose);
      own.set(n, was);
      if (m.together) anchorOf.set(n, [gx, pose.anchor === "bottom" ? gb : pose.anchor === "top" ? gt : gy]);
    });
  }
  // Big things first, so small things (tears, sparkles) stay on top.
  const order = p.layers.slice().sort((a, b) => (a.part === 0 ? -1 : b.part === 0 ? 1 : b.r.w * b.r.h - a.r.w * a.r.h));
  for (const L of order) {
    const pose = L.part ? own.get(L.part) : undefined;
    let m: Affine = wholeM;
    let alpha = whole.alpha, bright = whole.bright;
    if (pose) {
      const anchor = anchorOf.get(L.part) ?? [L.cx, pose.anchor === "bottom" ? L.bottom : pose.anchor === "top" ? L.y0 : L.cy];
      m = mul(wholeM, poseMatrix(pose, anchor[0], anchor[1], w, h));
      alpha *= pose.alpha; bright *= pose.bright;
    }
    drawLayer(out, L, m, alpha, bright);
  }
  return out;
}

/** All the frames, giving the server's other work a turn between frames. */
export async function renderFrames(p: Prepared, plan: Plan): Promise<Raster[]> {
  const frames: Raster[] = [];
  for (let i = 0; i < plan.frames; i++) {
    frames.push(renderFrame(p, plan, i));
    await new Promise<void>((r) => setImmediate(r));
  }
  return frames;
}

// ── The holder: a head with an empty screen ───────────────────────────

export interface Screen {
  x0: number; y0: number; x1: number; y1: number;
  /** 1 where the screen is (its glare and reflections included). */
  mask: Uint8Array;
}

/**
 * The empty screen of a holder picture (BeeZilla's blank head: a big dark rounded screen in a
 * white shell), or null. Dark, solid, big, near the middle, and filling most of its box.
 */
export function findScreen(r: Raster): Screen | null {
  const { w, h, d } = r;
  const n = w * h;
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3]!;
    if (a < 0.9) continue;
    if (Math.max(d[i * 4]!, d[i * 4 + 1]!, d[i * 4 + 2]!) / a <= 0.16) dark[i] = 1;
  }
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  let best: { x0: number; y0: number; x1: number; y1: number; area: number; pixels: number[] } | null = null;
  for (let s = 0; s < n; s++) {
    if (!dark[s] || seen[s]) continue;
    let top = 0;
    stack[top++] = s; seen[s] = 1;
    const c = { x0: w, y0: h, x1: 0, y1: 0, area: 0, pixels: [] as number[] };
    while (top) {
      const i = stack[--top]!;
      const x = i % w, y = (i - x) / w;
      c.area++; c.pixels.push(i);
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      if (x > 0 && dark[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[top++] = i - 1; }
      if (x < w - 1 && dark[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[top++] = i + 1; }
      if (y > 0 && dark[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[top++] = i - w; }
      if (y < h - 1 && dark[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[top++] = i + w; }
    }
    if (!best || c.area > best.area) best = c;
  }
  if (!best || best.area < n * 0.05) return null;
  const bw = best.x1 - best.x0 + 1, bh = best.y1 - best.y0 + 1;
  const mx = (best.x0 + best.x1) / 2 / w, my = (best.y0 + best.y1) / 2 / h;
  if (mx < 0.2 || mx > 0.8 || my < 0.2 || my > 0.85) return null;
  // Not the whole picture (a dark photo), and not a thin line.
  if (bw > w * 0.92 && bh > h * 0.92) return null;
  // Fill the holes (glare, reflections): everything in its box that the box's edge can't reach.
  const mask = new Uint8Array(n);
  for (const i of best.pixels) mask[i] = 1;
  const outside = new Uint8Array(bw * bh);
  let top = 0;
  const lstack = new Int32Array(bw * bh);
  const push = (x: number, y: number) => {
    const k = y * bw + x;
    if (outside[k] || mask[(best!.y0 + y) * w + best!.x0 + x]) return;
    outside[k] = 1; lstack[top++] = k;
  };
  for (let x = 0; x < bw; x++) { push(x, 0); push(x, bh - 1); }
  for (let y = 0; y < bh; y++) { push(0, y); push(bw - 1, y); }
  while (top) {
    const k = lstack[--top]!;
    const x = k % bw, y = (k - x) / bw;
    if (x > 0) push(x - 1, y); if (x < bw - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < bh - 1) push(x, y + 1);
  }
  let filled = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (!outside[y * bw + x]) { mask[(best.y0 + y) * w + best.x0 + x] = 1; filled++; }
  }
  if (filled / (bw * bh) < 0.6) return null;
  return { x0: best.x0, y0: best.y0, x1: best.x1, y1: best.y1, mask };
}

/**
 * Where an expression goes on a holder's screen: centred on it, as wide as it. For the blank
 * BeeZilla head (2048 px) that is the owner's own placement, 1024 px at x 512, y 704 (their
 * "Start Here" note) — checked in scripts/test-animate.ts.
 */
export function screenPlace(s: Screen): { x: number; y: number; side: number } {
  const sw = s.x1 - s.x0 + 1;
  const side = sw * SCREEN_FILL;
  return { x: (s.x0 + s.x1 + 1) / 2 - side / 2, y: (s.y0 + s.y1 + 1) / 2 + sw * SCREEN_DROP - side / 2, side };
}
/**
 * The owner's placement on the blank BeeZilla head, measured against the screen this file
 * finds there (1031 px wide, middle at 1022.5, 1207 on the 2048 px head): the expression
 * square is 1024/1031 of the screen's width, and its middle sits 9 px (0.87% of the screen's
 * width) below the screen's middle.
 */
export const SCREEN_FILL = 1024 / 1031;
export const SCREEN_DROP = 9 / 1031;

/**
 * Each frame shown on the holder's screen: light on dark glass (a "screen" blend), only
 * inside the screen, so the glare on the glass still shows over it.
 */
export function onScreen(frames: Raster[], stage: Raster, screen: Screen): Raster[] {
  const place = screenPlace(screen);
  const side = Math.max(1, Math.round(place.side));
  return frames.map((f) => {
    const face = resizeRaster(f, side, side);
    const out: Raster = { w: stage.w, h: stage.h, d: stage.d.slice() };
    const ox = Math.round(place.x), oy = Math.round(place.y);
    for (let y = Math.max(0, oy); y < Math.min(stage.h, oy + side); y++) {
      for (let x = Math.max(0, ox); x < Math.min(stage.w, ox + side); x++) {
        const i = y * stage.w + x;
        if (!screen.mask[i]) continue;
        const k = i * 4, f4 = ((y - oy) * side + (x - ox)) * 4;
        for (let c = 0; c < 3; c++) {
          const s = out.d[k + c]!, e = face.d[f4 + c]!;
          out.d[k + c] = s + e - s * e;
        }
      }
    }
    return out;
  });
}

// ── Files ─────────────────────────────────────────────────────────────

type Rgb = { r: number; g: number; b: number };

/** The background a GIF needs: what the plan says, else one that shows the drawing. */
export function gifBackground(plan: Plan, a: Analysis): Rgb | "clear" {
  const b = plan.background;
  if (b === "clear") return "clear";
  if (b === "black") return { r: 0, g: 0, b: 0 };
  if (b === "white") return { r: 1, g: 1, b: 1 };
  if (b) return b;
  if (a.bg.kind === "solid") return { r: a.bg.r, g: a.bg.g, b: a.bg.b };
  // Light drawings (glowing faces) on black, dark ones on white.
  return a.light >= 0.4 ? { r: 0, g: 0, b: 0 } : { r: 1, g: 1, b: 1 };
}

function toBytes(f: Raster, bg: Rgb | null): Uint8Array {
  const out = new Uint8Array(f.w * f.h * 4);
  for (let i = 0; i < f.w * f.h; i++) {
    const k = i * 4, a = f.d[k + 3]!;
    if (bg) {
      const keep = 1 - a;
      out[k] = Math.round(clampNum(f.d[k]! + bg.r * keep, 0, 1) * 255);
      out[k + 1] = Math.round(clampNum(f.d[k + 1]! + bg.g * keep, 0, 1) * 255);
      out[k + 2] = Math.round(clampNum(f.d[k + 2]! + bg.b * keep, 0, 1) * 255);
      out[k + 3] = 255;
    } else if (a > 0.0005) {
      out[k] = Math.round(clampNum(f.d[k]! / a, 0, 1) * 255);
      out[k + 1] = Math.round(clampNum(f.d[k + 1]! / a, 0, 1) * 255);
      out[k + 2] = Math.round(clampNum(f.d[k + 2]! / a, 0, 1) * 255);
      out[k + 3] = Math.round(clampNum(a, 0, 1) * 255);
    }
  }
  return out;
}

/** The looping GIF: one shared palette for every frame, so colours don't shimmer. */
export async function encodeGif(frames: Raster[], fps: number, bg: Rgb | "clear"): Promise<Uint8Array> {
  if (!frames.length) throw new Error("no frames");
  const { w, h } = frames[0]!;
  const clear = bg === "clear";
  const rgba = frames.map((f) => toBytes(f, clear ? null : bg));
  // The palette is learnt from a sample of every frame.
  const step = Math.max(1, Math.floor((w * h * frames.length) / 400_000));
  const sampleCount = Math.ceil((w * h) / step) * frames.length;
  const sample = new Uint8Array(sampleCount * 4);
  let s = 0;
  for (const f of rgba) {
    for (let i = 0; i < w * h; i += step) {
      sample[s++] = f[i * 4]!; sample[s++] = f[i * 4 + 1]!; sample[s++] = f[i * 4 + 2]!; sample[s++] = f[i * 4 + 3]!;
    }
  }
  const format = clear ? "rgba4444" : "rgb565";
  const palette = quantize(sample.subarray(0, s), 256, clear ? { format, oneBitAlpha: true } : { format });
  const clearIndex = clear ? palette.findIndex((c) => c.length > 3 && c[3] === 0) : -1;
  const gif = GIFEncoder();
  const delay = Math.round(1000 / fps);
  for (let i = 0; i < rgba.length; i++) {
    const index = applyPalette(rgba[i]!, palette, format);
    gif.writeFrame(index, w, h, {
      ...(i === 0 ? { palette, repeat: 0 } : {}),
      delay,
      ...(clear && clearIndex >= 0 ? { transparent: true, transparentIndex: clearIndex } : {}),
    });
    if (i % 4 === 3) await new Promise<void>((r) => setImmediate(r));
  }
  gif.finish();
  return gif.bytes();
}

/**
 * The image sequence as one PNG: the frames in a grid, left to right, row by row, see-through
 * kept. Compressed off the main thread (zlib's own pool), so a sheet never stalls the server.
 */
export async function framesSheet(frames: Raster[]): Promise<{ png: Uint8Array; cols: number; rows: number }> {
  const { w, h } = frames[0]!;
  const cols = Math.min(frames.length, Math.ceil(Math.sqrt(frames.length * 1.5)));
  const rows = Math.ceil(frames.length / cols);
  const W = cols * w, H = rows * h;
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < frames.length; i++) {
    const bytes = toBytes(frames[i]!, null);
    const ox = (i % cols) * w, oy = Math.floor(i / cols) * h;
    for (let y = 0; y < h; y++) rgba.set(bytes.subarray(y * w * 4, (y + 1) * w * 4), ((oy + y) * W + ox) * 4);
    if (i % 4 === 3) await new Promise<void>((r) => setImmediate(r));
  }
  return { png: await encodePng(rgba, W, H), cols, rows };
}

const deflateAsync = promisify(zlib.deflate);
/** Node's own CRC-32 (22.2+, native and fast), else the table below. */
const nativeCrc = (zlib as unknown as { crc32?: (data: Uint8Array, value?: number) => number }).crc32;
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(parts: Uint8Array[]): number {
  if (nativeCrc) return parts.reduce((v, b) => nativeCrc(b, v), 0) >>> 0;
  let c = 0xffffffff;
  for (const b of parts) for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32([head.subarray(4), data]), 0);
  return Buffer.concat([head, data, tail]);
}

/** RGBA → PNG (8-bit, colour + alpha), each row "Sub"-filtered, deflated asynchronously. */
export async function encodePng(rgba: Uint8Array, w: number, h: number): Promise<Uint8Array> {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  let sinceYield = 0;
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1), row = y * stride;
    raw[o] = 1;
    for (let x = 0; x < stride; x++) raw[o + 1 + x] = (rgba[row + x]! - (x >= 4 ? rgba[row + x - 4]! : 0)) & 255;
    // A turn for the server's other work about every megabyte, however wide the picture.
    sinceYield += stride;
    if (sinceYield >= 1 << 20) { sinceYield = 0; await new Promise<void>((r) => setImmediate(r)); }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = await deflateAsync(raw, { level: 6 });
  const out = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0)),
  ]);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/** A small PNG of a raster on a background (what the planning model is shown). */
export function previewPng(r: Raster, bg: Rgb): Uint8Array {
  const png = new PNG({ width: r.w, height: r.h });
  Buffer.from(toBytes(r, bg).buffer).copy(png.data);
  const out = PNG.sync.write(png, { colorType: 2 });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

// ── Numbered marks, so the model can tell which part is which ────────

// 3×5 digits, one row per string, "1" = lit.
const DIGITS = [
  "111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001",
  "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111",
];

/** The planner's picture: the drawing on its background, each part's number beside it in yellow. */
export function markedPreview(r: Raster, a: Analysis, bg: Rgb): Uint8Array {
  const m: Raster = { w: r.w, h: r.h, d: new Float32Array(r.w * r.h * 4) };
  for (let i = 0; i < r.w * r.h; i++) {
    const k = i * 4, keep = 1 - r.d[k + 3]!;
    m.d[k] = r.d[k]! + bg.r * keep; m.d[k + 1] = r.d[k + 1]! + bg.g * keep; m.d[k + 2] = r.d[k + 2]! + bg.b * keep; m.d[k + 3] = 1;
  }
  const scale = Math.max(2, Math.round(Math.min(r.w, r.h) / 110));
  const put = (x: number, y: number, on: boolean) => {
    if (x < 0 || y < 0 || x >= r.w || y >= r.h) return;
    const k = (y * r.w + x) * 4;
    if (on) { m.d[k] = 1; m.d[k + 1] = 0.85; m.d[k + 2] = 0.1; } else { m.d[k] = 0; m.d[k + 1] = 0; m.d[k + 2] = 0; }
  };
  const taken: Array<[number, number, number, number]> = [];
  const free = (x: number, y: number, tw: number, th: number) =>
    x >= 1 && y >= 1 && x + tw < r.w - 1 && y + th < r.h - 1 &&
    taken.every(([a, b, c, d]) => x + tw + 2 < a || x > c + 2 || y + th + 2 < b || y > d + 2);
  for (const p of a.parts) {
    const text = String(p.n);
    const tw = (text.length * 4 - 1) * scale, th = 5 * scale;
    // Above its highest pixel, else below its lowest, else beside its box; never over another number.
    const tries: Array<[number, number]> = [
      [p.top[0] - tw / 2, p.top[1] - th - 4], [p.bottom[0] - tw / 2, p.bottom[1] + 4],
      [p.x0 - tw - 4, p.cy - th / 2], [p.x1 + 4, p.cy - th / 2],
      [p.top[0] + tw, p.top[1] - th - 4], [p.top[0] - 2 * tw, p.top[1] - th - 4],
    ];
    const spot = tries.find(([x, y]) => free(Math.round(x), Math.round(y), tw, th)) ?? tries[0]!;
    const x = Math.round(clampNum(spot[0], 1, r.w - tw - 2)), y = Math.round(clampNum(spot[1], 1, r.h - th - 2));
    taken.push([x, y, x + tw, y + th]);
    for (let yy = -1; yy <= th; yy++) for (let xx = -1; xx <= tw; xx++) put(x + xx, y + yy, false);
    [...text].forEach((ch, ci) => {
      const g = DIGITS[Number(ch)]!;
      for (let gy = 0; gy < 5; gy++) for (let gx = 0; gx < 3; gx++) {
        if (g[gy * 3 + gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) put(x + (ci * 4 + gx) * scale + sx, y + gy * scale + sy, true);
      }
    });
  }
  return previewPng(m, { r: 0, g: 0, b: 0 });
}

// ── The whole job for one picture ────────────────────────────────────

/** What the planning model is asked, with the person's words and the parts. */
export function planPrompt(message: string, partsText: string, opts: { holderNearby?: boolean } = {}): string {
  const ask = String(message || "").replace(/\s+/g, " ").trim().slice(0, 600);
  return (
    "You are BeeZilla's animator. The person said: " + JSON.stringify(ask) + "\n\n" +
    "The picture is shown with a yellow number beside each separate part. The parts, in words:\n" + partsText + "\n\n" +
    "Plan a short looping animation that suits what this picture shows — for example: eyes blink, hearts beat, " +
    "tears or sweat drops fall, a spinner spins, fire flickers, a light bulb glows, stars twinkle, a nervous face " +
    "trembles, an angry face shakes, a dizzy spiral spins, a tongue wiggles, a thinking face looks up, a talking mouth " +
    "opens and closes (`talk` on the mouth's part). Pick motions " +
    "that make sense for each part; usually 1 to 4 motion lines.\n" +
    (opts.holderNearby
      ? "If this picture is an empty holder that other pictures go into (for example a blank robot head with an empty " +
        "screen) and not one of the things they asked to animate, answer `role stage` and nothing to move.\n"
      : "") +
    "If this picture is not one of the things they asked to animate, answer `skip` and why.\n\n" +
    "Answer ONLY with lines in this exact language, nothing else:\n" +
    "see <what the picture shows, in a few words>\n" +
    "say <one short sentence for the person: what the animation does>\n" +
    "role animate   (or: role stage, or: skip <why>)\n" +
    "frames <8 to 36>\n" +
    "fps <8 to 20>\n" +
    "background black   (or white: what it is meant to be shown on; glowing light art goes on black)\n" +
    "<motion> <what moves> [amount] [at <start>%-<end>%] [times <n>] [stagger] [together]\n\n" +
    "Motions: " + VERBS.join(", ") + ". `look` takes a direction (up, down, left, right, up-left, up-right…); " +
    "`spin` can say `backwards`. `talk` opens and closes a mouth, from its top edge down (`talk 3 times 4`: four syllables a loop).\n" +
    "What moves: `all` (the whole picture), or part numbers (`1 2`). Parts listed together move as one around " +
    "their shared middle only with `together` (a ring of dots that turns: `spin 1-8 together`).\n" +
    "Amounts are optional: a percentage of the picture's size (`bob all 3%`), or degrees for turning (`tilt 3 12°`). " +
    "`at 55%-70%` is when in the loop it happens (a blink); without it, it runs through the whole loop.\n\n" +
    "Example for a face with two square eyes:\n" +
    "see two glowing square eyes on a dark screen\n" +
    "say The eyes blink once while the face bobs gently.\n" +
    "role animate\nframes 24\nfps 12\nblink 1 2 at 58%-72%\nbob all 3%\n"
  );
}

export interface Animated {
  plan: Plan;
  gif: Uint8Array;
  sheet: Uint8Array;
  frames: number;
  w: number;
  h: number;
  /** The same animation on the holder's screen, when one was given. */
  staged?: Uint8Array;
  /** Something asked for that couldn't be done, in the person's words (a photo's background can't be see-through). */
  note?: string;
}

export type Planner = (pictureDataUrl: string, prompt: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;

/** Read, plan (with the model when given one), render and encode one picture. */
export async function animatePicture(
  bytes: Uint8Array,
  opts: Omit<AnimateOptions, "stage"> & { stage?: { bytes: Uint8Array } | null },
): Promise<AnimateOutcome> {
  const px = decodePicture(bytes);
  if ("error" in px) return { ok: false, error: px.error };
  let stage: Pixels | null = null;
  if (opts.stage) {
    const sp = decodePicture(opts.stage.bytes);
    if (!("error" in sp)) stage = sp;
  }
  return animatePixels(px, { ...opts, stage });
}

export interface AnimateOptions {
  message: string;
  planner?: Planner | null;
  side?: number;
  /** A holder picture (the blank head) is among the pictures: the model may say a picture is one. */
  holderNearby?: boolean;
  /** Also show the animation inside this holder's screen. */
  stage?: Pixels | null;
  /** A plan made before for this picture: no new look, the same motion ("show them in the head"). */
  reuse?: Plan | null;
}

export type AnimateOutcome = { ok: true; result: Animated; planError?: string } | { ok: false; error: string; plan?: Plan };

/** Plan (with the model when given one), render and encode one decoded picture. */
export async function animatePixels(px: Pixels, opts: AnimateOptions): Promise<AnimateOutcome> {
  const src = toRaster(px, opts.side ?? ANIMATION_SIDE);
  // See-through asked for: a plain background that reaches the edge is left out (cutLayers).
  const prepared = prepare(src, { clear: wantsClearBackground(opts.message) });
  const a = prepared.analysis;
  let plan: Plan | null = null;
  let planError: string | undefined;
  if (opts.planner && !opts.reuse) {
    // The model sees the same parts, with the same numbers, that the plan will move.
    const fallbackBg = gifBackground(fallbackPlan(a, opts.message), a);
    const bg = fallbackBg === "clear" ? { r: 0, g: 0, b: 0 } : fallbackBg;
    const url = "data:image/png;base64," + Buffer.from(markedPreview(src, a, bg)).toString("base64");
    const asked = await opts.planner(url, planPrompt(opts.message, describeParts(a), { holderNearby: opts.holderNearby }));
    if (asked.ok) {
      const read = parsePlan(asked.text, a.parts.length);
      if (read.role !== "animate") return { ok: false, error: read.role === "stage" ? "stage" : "skip", plan: read };
      if (read.motions.length) plan = read;
      else {
        planError = "the plan had no motion this picture can use";
        plan = { ...fallbackPlan(a, opts.message), see: read.see, dropped: read.dropped };
      }
    } else planError = asked.error;
  }
  // A plan kept from before (the same animation, now also shown in the holder) is used as it is.
  if (!plan && opts.reuse) plan = opts.reuse;
  if (!plan) plan = fallbackPlan(a, opts.message);
  if (!plan.say) plan.say = fallbackPlan(a, opts.message).say;
  const frames = await renderFrames(prepared, plan);
  // The size and background they asked for ("at 128 pixels on a see-through background"): the
  // GIFs only; the frames sheet keeps every frame at full size, to work from.
  const side = askedSide(opts.message);
  // Report the actual removal result, including unsafe plain-border cases (BZ071).
  const clear = wantsClearBackground(opts.message) && !prepared.clearRefused;
  const seen = frames;
  const sized = (fs: Raster[]) => (side ? fs.map((f) => shrink(f, side)) : fs);
  const bg = clear ? "clear" : gifBackground(plan, a);
  const gif = await encodeGif(sized(seen), plan.fps, bg);
  const sheet = (await framesSheet(frames)).png;
  let staged: Uint8Array | undefined;
  if (opts.stage) {
    const stage = toRaster(opts.stage, STAGE_SIDE);
    const screen = findScreen(stage);
    if (screen) staged = await encodeGif(sized(onScreen(seen, stage, screen)), plan.fps, clear ? "clear" : bg === "clear" ? { r: 0, g: 0, b: 0 } : bg);
  }
  return {
    ok: true,
    result: {
      plan, gif, sheet, frames: frames.length, w: prepared.w, h: prepared.h, ...(staged ? { staged } : {}),
      ...(prepared.clearRefused ? { note: "its background couldn't be made see-through without risking parts of the picture, so it was kept" } : {}),
    },
    ...(planError ? { planError } : {}),
  };
}

// ── The size and background the person asked for ─────────────────────

/**
 * The GIFs' size, when the words give one: "at 128 pixels", "128px", "128 x 128", or an icon
 * ("icon size", "for the app icon": 128). The longest side; never bigger than they are made.
 * (Owner, 2026-12-01: BeeZilla builds its own icon's animations, so it must make them icon-sized.)
 */
export function askedSide(message: string): number | null {
  const t = String(message || "").toLowerCase();
  const n = /\b(\d{2,4})\s*(?:px|pixels?)\b/.exec(t) ?? /\b(\d{2,4})\s*(?:x|×|by)\s*(\d{2,4})\b/.exec(t);
  if (n) {
    const v = Math.max(Number(n[1]), Number(n[2] ?? 0));
    return v >= 16 ? clampNum(v, 32, 1024) : null;
  }
  if (/\b(?:icon|favicon|emoji)[- ]?(?:size|sized)\b|\b(?:for|as) (?:an? |the |my |our |its )?(?:app |site |website |header |tab )?(?:icon|favicon)s?\b/.test(t)) return 128;
  return null;
}

/** "On a see-through background", "transparent background", "no background". */
export function wantsClearBackground(message: string): boolean {
  return /\b(?:see-?through|transparent|clear|no)\s+(?:background|backdrop)s?\b|\b(?:background|backdrop)s?\s+(?:see-?through|transparent|clear)\b/i.test(String(message || ""));
}

/**
 * A frame made smaller, its longest side `side`: each new pixel is the average of the pixels it
 * covers (premultiplied, so see-through edges stay clean). Bigger than it is: left as it is.
 */
export function shrink(f: Raster, side: number): Raster {
  const s = side / Math.max(f.w, f.h);
  if (!(s < 1)) return f;
  const nw = Math.max(1, Math.round(f.w * s)), nh = Math.max(1, Math.round(f.h * s));
  const taps = (n: number, nn: number) => {
    const out: Array<Array<[number, number]>> = [];
    const step = n / nn;
    for (let o = 0; o < nn; o++) {
      const a = o * step, b = a + step, list: Array<[number, number]> = [];
      for (let i = Math.floor(a); i < Math.min(n, Math.ceil(b)); i++) {
        const w = Math.min(b, i + 1) - Math.max(a, i);
        if (w > 1e-6) list.push([i, w / step]);
      }
      out.push(list);
    }
    return out;
  };
  const tx = taps(f.w, nw), ty = taps(f.h, nh);
  // Across first (each row), then down.
  const mid = new Float32Array(nw * f.h * 4);
  for (let y = 0; y < f.h; y++) for (let x = 0; x < nw; x++) {
    let r = 0, g = 0, b = 0, al = 0;
    for (const [i, w] of tx[x]!) { const k = (y * f.w + i) * 4; r += f.d[k]! * w; g += f.d[k + 1]! * w; b += f.d[k + 2]! * w; al += f.d[k + 3]! * w; }
    const o = (y * nw + x) * 4; mid[o] = r; mid[o + 1] = g; mid[o + 2] = b; mid[o + 3] = al;
  }
  const d = new Float32Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    let r = 0, g = 0, b = 0, al = 0;
    for (const [j, w] of ty[y]!) { const k = (j * nw + x) * 4; r += mid[k]! * w; g += mid[k + 1]! * w; b += mid[k + 2]! * w; al += mid[k + 3]! * w; }
    const o = (y * nw + x) * 4; d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = al;
  }
  return { w: nw, h: nh, d };
}

// ── Reading a GIF back (tests, and the checks the driver makes) ───────

/** Frames, size and loop flag of a GIF, by walking its blocks. */
export function gifInfo(bytes: Uint8Array): { ok: boolean; width: number; height: number; frames: number; loops: boolean; delaysCs: number[] } {
  const b = bytes;
  const bad = { ok: false, width: 0, height: 0, frames: 0, loops: false, delaysCs: [] as number[] };
  if (b.length < 13 || String.fromCharCode(b[0]!, b[1]!, b[2]!) !== "GIF") return bad;
  const width = b[6]! | (b[7]! << 8), height = b[8]! | (b[9]! << 8);
  let p = 13;
  if (b[10]! & 0x80) p += 3 * (1 << ((b[10]! & 7) + 1));
  let frames = 0, loops = false;
  const delaysCs: number[] = [];
  const skipSubBlocks = () => { while (p < b.length) { const n = b[p++]!; if (!n) break; p += n; } };
  while (p < b.length) {
    const id = b[p++]!;
    if (id === 0x3b) return { ok: true, width, height, frames, loops, delaysCs };
    if (id === 0x21) {
      const label = b[p++]!;
      if (label === 0xf9) { delaysCs.push(b[p + 2]! | (b[p + 3]! << 8)); }
      if (label === 0xff && String.fromCharCode(...b.subarray(p + 1, p + 12)) === "NETSCAPE2.0") loops = true;
      skipSubBlocks();
    } else if (id === 0x2c) {
      frames++;
      const flags = b[p + 8]!;
      p += 9;
      if (flags & 0x80) p += 3 * (1 << ((flags & 7) + 1));
      p++; // LZW minimum code size
      skipSubBlocks();
    } else return bad;
  }
  return bad;
}
