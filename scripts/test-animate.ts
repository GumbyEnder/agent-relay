// BeeZilla animates pictures (owner, 2026-11-30): "use Beezilla itself to animate each one of
// these into a GIF … create an image sequence that we can turn into a GIF … make it so it can
// do the whole pipeline." These checks hold the pipeline to that: the parts of a picture are
// found from its pixels, a written plan is read safely, the frames are the owner's own pixels
// moved (deterministic, seamless loops), the GIF is a real looping GIF, the frames sheet is
// the image sequence, the blank head is told apart as the holder and the faces land where the
// owner's "Start Here" note says, and a turn picks the right pictures from the words.
//
// usage: npx tsx scripts/test-animate.ts   (BZ_TEST_HEAD=<blank head PNG> also measures the real head)
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { PGlite } from "@electric-sql/pglite";

const A = await import("../src/lib/buzzy/animate");
const T = await import("../src/lib/buzzy/animateTurn");

let pass = 0;
let fail = 0;
async function ok(name: string, fn: () => unknown | Promise<unknown>) {
  try { await fn(); pass++; console.log("PASS ", name); }
  catch (e) { fail++; console.log("FAIL ", name, "—", (e as Error).message); }
}
function truthy(v: unknown, msg = "") { if (!v) throw new Error(msg || "expected true"); }
function eq(a: unknown, b: unknown, msg = "") {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg} got ${x}, wanted ${y}`);
}
function near(a: number, b: number, tol: number, msg = "") { if (Math.abs(a - b) > tol) throw new Error(`${msg} got ${a}, wanted ${b} ± ${tol}`); }

// ── Pictures made here ────────────────────────────────────────────────
type Px = { w: number; h: number; d: Uint8Array };
const canvas = (w: number, h: number, fill: [number, number, number, number] = [0, 0, 0, 0]): Px => {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set(fill, i * 4);
  return { w, h, d };
};
const rect = (p: Px, x0: number, y0: number, x1: number, y1: number, c: [number, number, number, number]) => {
  for (let y = Math.max(0, y0); y < Math.min(p.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(p.w, x1); x++) p.d.set(c, (y * p.w + x) * 4);
};
const disc = (p: Px, cx: number, cy: number, r: number, c: [number, number, number, number]) => {
  for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
    if (x < 0 || y < 0 || x >= p.w || y >= p.h) continue;
    if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) p.d.set(c, (y * p.w + x) * 4);
  }
};
const png = (p: Px): Uint8Array => {
  const out = new PNG({ width: p.w, height: p.h });
  Buffer.from(p.d.buffer).copy(out.data);
  const b = PNG.sync.write(out);
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
};
const WHITE: [number, number, number, number] = [240, 250, 255, 255];
const BLUE: [number, number, number, number] = [150, 220, 255, 255];

/** Two square eyes on see-through, like the owner's Neutral face. */
function eyes(): Uint8Array {
  const p = canvas(200, 200);
  rect(p, 40, 80, 80, 120, WHITE);
  rect(p, 120, 80, 160, 120, WHITE);
  return png(p);
}
/** Eight dots on a ring (a loading spinner). */
function spinner(): Uint8Array {
  const p = canvas(200, 200);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * 2 * Math.PI;
    disc(p, 100 + 60 * Math.cos(a), 104 + 60 * Math.sin(a), 11, [40 + k * 25, 40 + k * 25, 40 + k * 25, 255]);
  }
  return png(p);
}
/** Two eyes, each with a dotted tear column under it (the owner's Crying face). */
function crying(): Uint8Array {
  const p = canvas(240, 240);
  rect(p, 40, 70, 100, 82, BLUE); rect(p, 64, 82, 76, 110, BLUE);
  rect(p, 140, 70, 200, 82, BLUE); rect(p, 164, 82, 176, 110, BLUE);
  for (let y = 118; y < 190; y += 5) { for (const x of [62, 67, 72]) disc(p, x, y, 1.4, BLUE); for (const x of [162, 167, 172]) disc(p, x, y, 1.4, BLUE); }
  rect(p, 95, 170, 145, 176, WHITE);
  return png(p);
}
/** A blank head: a white shell, a big black screen with a glare blob, see-through around. */
function head(side = 512): Uint8Array {
  const p = canvas(side, side);
  const s = side / 512;
  disc(p, 256 * s, 290 * s, 200 * s, [245, 245, 245, 255]);
  rect(p, Math.round(127 * s), Math.round(209 * s), Math.round(385 * s), Math.round(395 * s), [4, 4, 6, 255]);
  disc(p, 160 * s, 240 * s, 10 * s, [230, 230, 230, 255]);   // glare on the glass
  return png(p);
}

// ── Reading pictures ──────────────────────────────────────────────────
await ok("PNG and JPEG are read; GIF, WebP and anything else say what they are", () => {
  const p = A.decodePicture(eyes());
  truthy(!("error" in p) && p.width === 200 && p.height === 200, JSON.stringify("error" in p ? p : p.width));
  const j = jpeg.encode({ width: 16, height: 8, data: Buffer.alloc(16 * 8 * 4, 128) }, 90);
  const jp = A.decodePicture(new Uint8Array(j.data));
  truthy(!("error" in jp) && jp.width === 16, "jpeg");
  truthy("error" in A.decodePicture(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0])), "gif");
  const webp = new Uint8Array(16); webp.set([0x52, 0x49, 0x46, 0x46], 0); webp.set([0x57, 0x45, 0x42, 0x50], 8);
  const w = A.decodePicture(webp);
  truthy("error" in w && /WebP/.test(w.error), JSON.stringify(w));
  truthy("error" in A.decodePicture(new Uint8Array([1, 2, 3, 4])), "junk");
  // A second header (another size for the decoder to use) is refused before decoding.
  const one = Buffer.from(png(canvas(8, 8, [0, 0, 0, 255])));
  const second = Buffer.from(one.subarray(8, 33));
  second.writeUInt32BE(20000, 8);
  second.writeUInt32BE(20000, 12);
  const twice = Buffer.concat([one.subarray(0, 33), second, one.subarray(33)]);
  const two = A.decodePicture(new Uint8Array(twice));
  truthy("error" in two && /broken PNG/.test(two.error), JSON.stringify(two));
  const tiny = A.decodePicture(png(canvas(4, 4, [255, 255, 255, 255])));
  truthy("error" in tiny && /too small/.test(tiny.error), "a 4 px picture");
  // A small file that claims a huge picture is refused from its header, before any decoding.
  const bomb = Buffer.from(png(canvas(8, 8, [0, 0, 0, 255])));
  bomb.writeUInt32BE(20000, 16); bomb.writeUInt32BE(20000, 20);
  const t0 = Date.now();
  const big = A.decodePicture(new Uint8Array(bomb));
  truthy("error" in big && /too big/.test(big.error) && Date.now() - t0 < 50, JSON.stringify(big));
});

await ok("a big picture is worked at 480 px, area-averaged (no dark fringe on see-through edges)", () => {
  const big = canvas(1000, 500);
  rect(big, 0, 0, 501, 500, [255, 255, 255, 255]);
  const px = A.decodePicture(png(big));
  if ("error" in px) throw new Error(px.error);
  const r = A.toRaster(px, 480);
  eq([r.w, r.h], [480, 240], "size:");
  // The edge pixel covers source 500–502.08: one white pixel of 2.08, so about half as solid,
  // and still white once unpremultiplied (no dark fringe).
  const k = (100 * 480 + 240) * 4;
  near(r.d[k + 3]!, 1 / 2.0833, 0.02, "alpha at the edge:");
  near(r.d[k]! / r.d[k + 3]!, 1, 0.01, "colour at the edge:");
});

// ── Finding the parts ─────────────────────────────────────────────────
const analysed = (bytes: Uint8Array, side = 480) => {
  const px = A.decodePicture(bytes);
  if ("error" in px) throw new Error(px.error);
  return A.prepare(A.toRaster(px, side));
};

await ok("two square eyes: two parts, a matching pair, on a see-through background", () => {
  const a = analysed(eyes()).analysis;
  eq(a.bg.kind, "clear");
  eq(a.parts.length, 2, "parts:");
  eq(a.pair, [1, 2], "pair:");
  truthy(a.parts[0]!.cx < a.parts[1]!.cx, "numbered left to right");
  truthy(/matching pair/.test(A.describeParts(a)), A.describeParts(a));
  truthy(a.light > 0.9, "light art");
});

await ok("eight dots on a ring: a ring (never also \"a pair of eyes\"), and the shapes alone make it spin", () => {
  const a = analysed(spinner()).analysis;
  eq(a.parts.length, 8, "parts:");
  truthy(a.ring, "ring");
  eq(a.pair, null, "no pair on a ring:");
  const plan = A.fallbackPlan(a);
  eq(plan.motions.map((m) => [m.verb, m.targets]), [["spin", "all"]]);
  // It turns around the ring's own middle (4 px below the picture's), not the picture's.
  near(a.my, 104, 3, "the drawing's middle:");
});

await ok("a dotted tear column under each eye is its own part, not part of the eye", () => {
  const a = analysed(crying()).analysis;
  // Two eyes (bar + stem joined), two tear columns, one mouth.
  eq(a.parts.length, 5, A.describeParts(a));
  const tears = a.parts.filter((p) => p.cy > 0.5 * a.h && (p.y1 - p.y0) > (p.x1 - p.x0));
  eq(tears.length, 2, "two tall dotted columns:");
});

await ok("a picture of thousands of specks stays quick (no comparing every speck with every other)", () => {
  const p = canvas(480, 480);
  for (let y = 0; y < 480; y += 3) for (let x = (y / 3) % 2; x < 480; x += 3) p.d.set([255, 255, 255, 255], (y * 480 + x) * 4);
  const t0 = Date.now();
  const a = analysed(png(p)).analysis;
  truthy(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
  truthy(a.parts.length <= A.MAX_PARTS, String(a.parts.length));
});

await ok("a drawing on a plain coloured background: parts found, and a moved part leaves background behind", () => {
  const p = canvas(200, 200, [30, 120, 60, 255]);
  rect(p, 80, 80, 120, 120, [250, 230, 40, 255]);
  const prep = analysed(png(p), 200);
  const a = prep.analysis;
  eq(a.bg.kind, "solid");
  eq(a.parts.length, 1);
  const plan = A.parsePlan("frames 8\nsway 1 20%", 1);
  const f = A.renderFrame(prep, plan, 2);   // a quarter of the way: moved right by 20%
  const k = (100 * 200 + 85) * 4;            // where the square's left edge was
  near(f.d[k]!, 30 / 255, 0.02, "red at the old spot:");
  near(f.d[k + 1]!, 120 / 255, 0.02, "green at the old spot:");
});

await ok("a photo-like picture has no parts, and only `all` moves (a slow zoom)", () => {
  const p = canvas(120, 90);
  for (let i = 0; i < 120 * 90; i++) p.d.set([(i * 37) % 255, (i * 91) % 255, (i * 13) % 255, 255], i * 4);
  const a = analysed(png(p), 120).analysis;
  eq(a.bg.kind, "busy");
  eq(a.parts.length, 0);
  eq(A.fallbackPlan(a).motions.map((m) => m.verb), ["zoom"]);
});

// ── Reading the plan ──────────────────────────────────────────────────
await ok("a plan is read in any form the model writes it, and nothing outside it is used", () => {
  const plan = A.parsePlan([
    "```",
    "see Two glowing square eyes",
    "say The eyes blink while the face bobs.",
    "role animate",
    "frames 400",
    "fps 2",
    "- Blink: parts 1 and 2 at 55%-70%",
    "* bob all 3%",
    "1. spin 3-5 together backwards times 2",
    "tilt 4 12° stagger",
    "look 1 2 up-right 6%",
    "explode 1",
    "pulse 9",
    "glow 1 9",
    "```",
  ].join("\n"), 5);
  eq(plan.see, "Two glowing square eyes");
  eq(plan.frames, A.FRAMES_MAX, "frames clamped:");
  eq(plan.fps, A.FPS_MIN, "fps clamped:");
  eq(plan.motions.map((m) => m.verb), ["blink", "bob", "spin", "tilt", "look", "glow"]);
  const [blink, bob, spin, tilt, look, glow] = plan.motions;
  eq([blink!.targets, blink!.from, blink!.to], [[1, 2], 0.55, 0.7]);
  eq([bob!.targets, bob!.amount], ["all", 0.03]);
  eq([spin!.targets, spin!.together, spin!.back, spin!.times], [[3, 4, 5], true, true, 2]);
  eq([tilt!.targets, tilt!.amount, tilt!.stagger], [[4], 12, true]);
  eq([look!.dir, look!.amount], ["up-right", 0.06]);
  eq(glow!.targets, [1], "part 9 doesn't exist:");
  truthy(plan.dropped.some((d) => /explode/.test(d)), "unknown verb dropped");
  truthy(plan.dropped.some((d) => /pulse 9/.test(d)), "a motion on a part that doesn't exist is dropped");
});

await ok("a holder is told apart (role stage), and a picture that isn't asked for is skipped", () => {
  eq(A.parsePlan("see a blank robot head\nrole stage", 3).role, "stage");
  const s = A.parsePlan("skip it is the empty head the faces go into", 3);
  eq([s.role, s.why], ["skip", "it is the empty head the faces go into"]);
});

// ── Moving ────────────────────────────────────────────────────────────
await ok("every steady motion loops without a jump: the end of the loop meets its start", () => {
  for (const verb of A.VERBS) {
    if (verb === "tremble" || verb === "flicker") continue;   // deliberately jittery
    const m = A.parsePlan(`${verb} all`, 1).motions[0]!;
    const a = A.poseAt(m, 0, 0, 1, 0), b = A.poseAt(m, 1 - 1e-6, 0, 1, 23);
    // A falling or rising drop is invisible at both ends (it fades out, then in again at the top).
    if (verb === "fall" || verb === "rise") { near(a.alpha, 0, 1e-3, `${verb} start:`); near(b.alpha, 0, 1e-3, `${verb} end:`); continue; }
    for (const k of ["dx", "dy", "sx", "sy", "alpha", "bright"] as const) near(a[k], b[k], 1e-3, `${verb} ${k}:`);
    near(Math.cos(a.rot), Math.cos(b.rot), 1e-3, `${verb} turn:`);
  }
});

await ok("a blink closes the eyes only inside its time, and the frames are the same every time", async () => {
  const prep = analysed(eyes(), 200);
  const plan = A.parsePlan("frames 20\nblink 1 2 at 50%-70%", 2);
  const open = A.renderFrame(prep, plan, 2), shut = A.renderFrame(prep, plan, 12);
  const at = (f: { d: Float32Array }, x: number, y: number) => f.d[(y * 200 + x) * 4 + 3]!;
  near(at(open, 60, 84), 1, 0.01, "open eye, near its top:");
  near(at(shut, 60, 84), 0, 0.05, "shut eye, near its top:");
  near(at(shut, 60, 100), 1, 0.05, "shut eye, its middle line:");
  const g1 = await A.encodeGif(await A.renderFrames(prep, plan), plan.fps, { r: 0, g: 0, b: 0 });
  const g2 = await A.encodeGif(await A.renderFrames(prep, plan), plan.fps, { r: 0, g: 0, b: 0 });
  eq(Buffer.from(g1).equals(Buffer.from(g2)), true, "same plan, same GIF:");
});

// ── Files ─────────────────────────────────────────────────────────────
await ok("the GIF loops forever with every frame at the plan's speed; the sheet holds every frame", async () => {
  const out = await A.animatePicture(eyes(), { message: "animate this", planner: null });
  if (!out.ok) throw new Error(out.error);
  const info = A.gifInfo(out.result.gif);
  eq([info.ok, info.loops, info.frames, info.width, info.height], [true, true, 24, 200, 200]);
  truthy(info.delaysCs.every((d) => d === Math.round(100 / 12)), JSON.stringify(info.delaysCs));
  const sheet = PNG.sync.read(Buffer.from(out.result.sheet));   // a standard decoder reads it
  truthy(sheet.width % 200 === 0 && sheet.height % 200 === 0, `${sheet.width}×${sheet.height}`);
  truthy((sheet.width / 200) * (sheet.height / 200) >= 24, "room for every frame");
  // See-through kept in the image sequence (a corner of a frame is clear).
  eq(sheet.data[3], 0, "corner alpha:");
  eq(out.result.plan.by, "parts");
});

await ok("the sheet's own PNG writer round-trips every pixel", async () => {
  const rgba = new Uint8Array(37 * 11 * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 53 + (i >> 3)) & 255;
  const back = PNG.sync.read(Buffer.from(await A.encodePng(rgba, 37, 11)));
  eq([back.width, back.height], [37, 11]);
  eq(Buffer.from(back.data).equals(Buffer.from(rgba)), true, "pixels:");
});

await ok("a see-through GIF can be asked for, and keeps a real transparent colour", async () => {
  const prep = analysed(eyes(), 120);
  const plan = A.parsePlan("frames 8\nbackground clear\npulse all", 2);
  eq(A.gifBackground(plan, prep.analysis), "clear");
  const gif = await A.encodeGif(await A.renderFrames(prep, plan), 10, "clear");
  eq(A.gifInfo(gif).frames, 8);
});

// ── The model's part ──────────────────────────────────────────────────
await ok("the model gets the picture with its parts numbered, and its plan is the one used", async () => {
  let prompt = "", url = "";
  const out = await A.animatePicture(eyes(), {
    message: "Animate each of these expressions into a GIF.",
    planner: async (u, p) => { url = u; prompt = p; return { ok: true, text: "see two square eyes\nsay They wink.\nframes 12\nfps 10\nblink 2\n" }; },
  });
  if (!out.ok) throw new Error(out.error);
  truthy(url.startsWith("data:image/png;base64,"), "a PNG");
  truthy(/1\. middle left/.test(prompt) && /matching pair/.test(prompt) && /Animate each of these/.test(prompt), prompt.slice(0, 400));
  eq([out.result.plan.by, out.result.plan.say, out.result.frames], ["model", "They wink.", 12]);
});

await ok("a failed look, or a plan with nothing usable, still gives a GIF from the shapes alone", async () => {
  const failed = await A.animatePicture(eyes(), { message: "gif", planner: async () => ({ ok: false, error: "timeout" }) });
  truthy(failed.ok && failed.result.plan.by === "parts" && failed.planError === "timeout", JSON.stringify(failed.ok ? failed.result.plan : failed));
  const empty = await A.animatePicture(eyes(), { message: "gif", planner: async () => ({ ok: true, text: "say It dances.\nmoonwalk 1" }) });
  truthy(empty.ok && empty.result.plan.motions.length > 0 && /no motion/.test(empty.planError ?? ""), JSON.stringify(empty.ok ? empty.planError : empty));
});

await ok("with no model, the motion the person named still happens (look up and to the right, spin, bounce)", async () => {
  const a = analysed(eyes()).analysis;
  const look = A.fallbackPlan(a, "Animate the neutral one again, but make it look up and to the right.");
  eq(look.motions.map((m) => [m.verb, m.targets, m.dir ?? null]), [["look", [1, 2], "up-right"]]);
  eq(look.say, "It looks up and to the right, as asked.");
  eq(A.fallbackPlan(a, "I hope you can animate the rocket").motions.map((m) => m.verb), ["blink", "bob"], "hope and rocket name no motion:");
  eq(A.fallbackPlan(a, "make it spin and bounce").motions.map((m) => m.verb), ["spin", "bounce"]);
  eq(A.fallbackPlan(a, "make the right one wink").motions.map((m) => [m.verb, m.targets]), [["blink", [2]]]);
  eq(A.fallbackPlan(a, "animate this").motions.map((m) => m.verb), ["blink", "bob"], "nothing named: the shapes decide:");
  const slow = await A.animatePicture(eyes(), { message: "make it look left", planner: async () => ({ ok: false, error: "took too long" }) });
  truthy(slow.ok && slow.result.plan.motions.some((m) => m.verb === "look" && m.dir === "left"), "a late look still honours the words");
});

await ok("a kept plan is used as it is, with no new look (the same animation, shown in the holder)", async () => {
  let asked = 0;
  const kept = A.parsePlan("say The ring spins.\nframes 12\nspin all", 8);
  const out = await A.animatePicture(spinner(), { message: "show it inside the head", planner: async () => { asked++; return { ok: true, text: "pulse all" }; }, reuse: kept, stage: { bytes: head() } });
  truthy(out.ok && out.result.frames === 12 && out.result.plan.say === "The ring spins." && Boolean(out.result.staged), "the kept plan, and the holder version");
  eq(asked, 0, "no new look:");
});

await ok("the model can call a picture the holder or not one of them; nothing is made then", async () => {
  const st = await A.animatePicture(head(), { message: "animate the faces", planner: async () => ({ ok: true, text: "see a blank robot head\nrole stage" }) });
  truthy(!st.ok && st.error === "stage", JSON.stringify(st));
  const sk = await A.animatePicture(eyes(), { message: "animate the faces", planner: async () => ({ ok: true, text: "skip it's a logo" }) });
  truthy(!sk.ok && sk.error === "skip" && sk.plan?.why === "it's a logo", JSON.stringify(sk));
});

// ── The holder ────────────────────────────────────────────────────────
await ok("the blank head's screen is found (its glare included), and a face picture has none", () => {
  const px = A.decodePicture(head());
  if ("error" in px) throw new Error(px.error);
  const s = A.findScreen(A.toRaster(px, 512));
  truthy(s, "a screen");
  eq([s!.x0, s!.y0, s!.x1, s!.y1], [127, 209, 384, 394], "box:");
  truthy(s!.mask[240 * 512 + 160] === 1, "the glare is part of the screen");
  const e = A.decodePicture(eyes());
  if ("error" in e) throw new Error(e.error);
  eq(A.findScreen(A.toRaster(e, 200)), null, "eyes have no screen:");
});

await ok("on the real head the face lands where the owner's note says (1024 px at 512, 704)", () => {
  // The screen this file finds on the owner's 2048 px blank head.
  const place = A.screenPlace({ x0: 507, y0: 836, x1: 1537, y1: 1577, mask: new Uint8Array(0) });
  near(place.side, 1024, 1, "side:");
  near(place.x, 512, 2, "x:");
  near(place.y, 704, 2, "y:");
  const real = process.env.BZ_TEST_HEAD;
  if (real && existsSync(real)) {
    const px = A.decodePicture(new Uint8Array(readFileSync(real)));
    if ("error" in px) throw new Error(px.error);
    const s = A.findScreen(A.toRaster(px, 2048));
    truthy(s, "the real head's screen");
    const p = A.screenPlace(s!);
    near(p.side, 1024, 3, "real side:"); near(p.x, 512, 3, "real x:"); near(p.y, 704, 3, "real y:");
  }
});

await ok("shown in the head: light lands only on the screen, and the shell is untouched", async () => {
  const out = await A.animatePicture(eyes(), { message: "show them in the head", planner: null, stage: { bytes: head() } });
  if (!out.ok || !out.result.staged) throw new Error("no staged GIF");
  const info = A.gifInfo(out.result.staged);
  eq([info.frames, info.width], [24, A.STAGE_SIDE > 512 ? 512 : A.STAGE_SIDE], "frames and size:");
  const px = A.decodePicture(head());
  if ("error" in px) throw new Error(px.error);
  const stage = A.toRaster(px, 512);
  const scr = A.findScreen(stage)!;
  const f = A.onScreen([A.toRaster(A.decodePicture(eyes()) as never, 480)], stage, scr)[0]!;
  const shell = (40 * 512 + 256) * 4, inScreen = (300 * 512 + 196) * 4;
  eq([f.d[shell], f.d[shell + 3]], [stage.d[shell], stage.d[shell + 3]], "shell pixel:");
  truthy(f.d[inScreen]! > stage.d[inScreen]! + 0.3, "an eye lights the screen");
});

// ── What the words ask for ────────────────────────────────────────────
await ok("animation asks are told from video asks, questions and passing mentions", () => {
  for (const m of [
    "Animate each of these expressions into a GIF.", "make this one into an animated GIF", "turn these into gifs",
    "can you animate this?", "make it blink", "Make them all spin", "make an image sequence from the neutral face",
    "give me a sprite sheet of this", "animate the wink one", "make a gif of it",
  ]) truthy(T.wantsAnimation(m), m);
  for (const m of [
    "make an animation video about photosynthesis", "how do I make a GIF?", "what is a sprite sheet?",
    "I hate gifs", "draw me a duck", "make the sky darker", "keep going", "make a presentation with some gifs in it",
    "write a blog post about gifs",
  ]) truthy(!T.wantsAnimation(m), m);
  truthy(T.wantsStage("show them inside the blank BeeZilla head"), "inside the head");
  truthy(T.wantsStage("put each face on BeeZilla's screen"), "on the screen");
  truthy(!T.wantsStage("animate each of these"), "no holder named");
  truthy(T.asksForTheRest("keep going") && T.asksForTheRest("do the rest") && !T.asksForTheRest("animate this"), "the rest");
});

const TITLES = [
  "BeeZilla-Blank-Circle-Safe.png", "Circle-Expression-01-Neutral.png", "Circle-Expression-02-Happy-Eyes.png",
  "Circle-Expression-03-Wink.png", "Circle-Expression-08-Sweating.png", "Circle-Expression-13-Nervous.png",
  "Circle-Expression-14-Loading.png", "Circle-Expression-15-Happy-Smile.png", "Circle-Expression-16-Fire-Eyes-Frown.png",
  "Circle-Expression-18-Fire-Eyes.png", "Circle-Expression-22-Sweating-Alarm.png", "Circle-Expression-23-Nervous-Springs.png",
];
const BOARD = TITLES.map((title, i) => ({ id: 100 + i, title, x: (i % 4) * 220, y: Math.floor(i / 4) * 200 }));
const id = (t: string) => BOARD.find((b) => b.title.includes(t))!.id;

await ok("a picture is named by the words only it has, or all of its own words", () => {
  eq(T.namedPictures("animate the wink one", BOARD), [id("Wink")]);
  eq(T.namedPictures("make the happy eyes blink", BOARD), [id("Happy-Eyes")]);
  eq(T.namedPictures("animate fire eyes", BOARD), [id("18-Fire-Eyes")]);
  eq(T.namedPictures("animate the fire eyes frown", BOARD), [id("Fire-Eyes-Frown")]);
  eq(T.namedPictures("make nervous tremble", BOARD), [id("13-Nervous")]);
  eq(T.namedPictures("animate the sweating alarm one", BOARD), [id("Sweating-Alarm")]);
  eq(T.namedPictures("animate the wink and the loading ones", BOARD), [id("Wink"), id("Loading")]);
  eq(T.namedPictures("Animate each of these expressions into a GIF.", BOARD), [], "words every picture shares name none:");
});

await ok("which pictures: the rest, named, every one, added, pointed, the only one — capped, the rest left", () => {
  const base = { message: "", pointed: null, attached: [] as number[], board: BOARD, conversation: [] as number[], newestMade: null, done: new Set<number>(), continuing: false };
  const all = T.pickSources({ ...base, message: "Animate each of these expressions into a GIF.", max: 5 });
  eq([all.why, all.ids.length, all.left.length], ["all on the board", 5, 7]);
  eq(all.ids[0], id("BeeZilla-Blank"), "board order, top left first:");
  const rest = T.pickSources({ ...base, message: "keep going", continuing: true, done: new Set(all.ids), max: 5 });
  eq([rest.why, rest.ids], ["the rest", all.left.slice(0, 5)]);
  eq(T.pickSources({ ...base, message: "animate the wink one", pointed: id("Loading") }).ids, [id("Wink")], "named beats pointed:");
  eq(T.pickSources({ ...base, message: "animate this", pointed: id("Loading") }).ids, [id("Loading")]);
  eq(T.pickSources({ ...base, board: [], message: "animate this", attached: [7] }).ids, [7]);
  eq(T.pickSources({ ...base, board: [BOARD[3]!], message: "make it blink" }).ids, [BOARD[3]!.id]);
  eq(T.pickSources({ ...base, board: [], message: "make it a gif", newestMade: 55 }).ids, [55]);
  eq(T.pickSources({ ...base, board: [], message: "make it a gif" }).why, "none");
  // Where they should be shown names no picture to animate: all of them, the head kept as the holder later.
  const trio = [{ id: 1, title: "Blank Head.png", x: 0, y: 0 }, { id: 2, title: "Wink.png", x: 300, y: 0 }, { id: 3, title: "Smile.png", x: 600, y: 0 }];
  eq(T.pickSources({ ...base, board: trio, message: "Animate all of them inside the blank head" }).ids, [1, 2, 3]);
  eq(T.pickSources({ ...base, board: trio, message: "Show the wink one inside the blank head" }).ids, [2]);
  // "Keep going" when every one is done says so; it never animates something else instead.
  eq(T.pickSources({ ...base, board: trio, message: "keep going", continuing: true, done: new Set([1, 2, 3]), conversation: [7], newestMade: 8 }).why, "none");
  // GIFs and frame sheets on the board are what was made, not more stills to animate.
  const withMade = [...BOARD, { id: 900, title: "anim-Circle-Expression-03-Wink.gif", x: 0, y: 2000 }, { id: 901, title: "frames-Circle-Expression-03-Wink.png", x: 300, y: 2000 }];
  const again = T.pickSources({ ...base, board: withMade, message: "animate all of them", max: 40 });
  truthy(!again.ids.includes(900) && !again.ids.includes(901) && again.ids.length === BOARD.length, JSON.stringify(again));
  truthy(!T.pickSources({ ...base, board: withMade, message: "keep going", continuing: true, done: new Set(BOARD.map((b) => b.id)) }).ids.length, "nothing left once every still is done");
});

// ── A whole turn's work on a real database ───────────────────────────
await ok("a turn's run: the head kept as the holder, each face animated, files kept and remembered (PGlite)", async () => {
  const pg = new PGlite();
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0048_buzzy_assets.sql"), "utf8"));
  await pg.exec("ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS session_id TEXT; ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS job_id TEXT;");
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0086_buzzy_animations.sql"), "utf8"));
  const pics: Array<[number, string, Uint8Array]> = [[1, "BeeZilla-Blank-Circle-Safe.png", head()], [2, "Circle-Expression-01-Neutral.png", eyes()], [3, "Circle-Expression-14-Loading.png", spinner()]];
  for (const [n, name, body] of pics) {
    await pg.query("INSERT INTO buzzy_assets (id, user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES ($1, 'u1', $2, $3, $3, 'image/png', $4, $5)", [n, "src" + n, name, body.byteLength, body]);
  }
  await pg.exec("SELECT setval(pg_get_serial_sequence('buzzy_assets', 'id'), 10)");
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((part, i) => { text += part + (i < values.length ? "$" + (i + 1) : ""); });
    return pg.query(text, values).then((r) => r.rows);
  }) as unknown as Parameters<typeof T.runAnimations>[0];
  (sql as unknown as { query: (t: string, v: unknown[]) => Promise<unknown[]> }).query = (t, v) => pg.query(t, v).then((r) => r.rows);
  const flows: string[] = [];
  const asked: string[] = [];
  const run = await T.runAnimations(sql, "u1", pics.map(([n, t]) => ({ id: n, title: t })), {
    message: "Animate each of these expressions into a GIF, inside the blank head",
    sessionId: "s1", canLook: true, stageWanted: true, board: [], left: [9], batch: "b1", pick: "all on the board",
    onFlow: (f) => flows.push(`${f.id}:${f.state}`),
    planner: async (_u, p) => {
      asked.push(p);
      return /sit on a ring/.test(p)
        ? { ok: true, text: "see a loading spinner\nsay The dots spin round.\nspin 1-8 together" }
        : { ok: true, text: "see two square eyes\nsay The eyes blink.\nblink 1 2 at 55%-70%" };
    },
  });
  eq(run.stage?.id, 1, "the head is the holder:");
  eq(run.made.map((m) => m.sourceId), [2, 3], "each face, in the order asked:");
  eq(asked.length, 2, "the head isn't sent to be planned:");
  truthy(run.made.every((m) => m.staged && m.gif.url.startsWith("/api/buzzy/assets/")), "a GIF and a holder version each");
  eq(run.left, [9], "the ones past the limit stay left:");
  const rows = await pg.query<{ source_asset_id: number; gif_asset_id: number | null; plan: { say?: string; role?: string } }>("SELECT source_asset_id, gif_asset_id, plan FROM buzzy_animations WHERE user_id = 'u1' ORDER BY source_asset_id");
  eq(rows.rows.map((r) => [Number(r.source_asset_id), r.gif_asset_id === null ? r.plan.role : r.plan.say]), [[1, "stage"], [2, "The eyes blink."], [3, "The dots spin round."]], "the holder remembered without a GIF, then each face:");
  const files = await pg.query<{ filename: string; content_type: string; session_id: string }>("SELECT filename, content_type, session_id FROM buzzy_assets WHERE id > 10 ORDER BY id");
  truthy(files.rows.some((f) => f.filename === "anim-Circle-Expression-01-Neutral.gif" && f.content_type === "image/gif" && f.session_id === "s1"), JSON.stringify(files.rows));
  truthy(files.rows.some((f) => f.filename === "frames-Circle-Expression-14-Loading.png"), "the frames sheet");
  eq([...(await T.alreadyAnimated(sql, "u1", "b1"))].sort(), [1, 2, 3], "done for keep going, the holder included:");
  eq([...(await T.alreadyAnimated(sql, "u1", "another request"))], [], "another request's batch starts fresh:");
  eq(await T.lastBatch(sql, "u1", "s1"), { batch: "b1", everyPicture: true }, "the conversation's last request, for every picture:");
  eq(await T.lastBatch(sql, "u1", "another conversation"), null, "none in another conversation:");
  truthy(T.newBatch("s1", "animate each of these") !== T.newBatch("s1", "animate each of these"), "the same words asked again are a new batch");
  truthy(flows[0] === "animate:ready:running" && flows[flows.length - 1] === "animate:ready:done", flows.join(" "));
  truthy(flows.filter((f) => /^out:\d+:done$/.test(f)).length === 4, "a GIF and a holder version each, as they are made: " + flows.join(" "));
  const note = T.animationNote(run, { stageWanted: true });
  truthy(/2 animated GIFs were ALREADY made/.test(note) && /The dots spin round/.test(note) && /BeeZilla-Blank/.test(note) && /keep going/.test(note), note);
  const step = T.boardStep(run)!;
  eq(step.items.map((i) => i.near), ["/api/buzzy/assets/2", run.made[0]!.gif.url, "/api/buzzy/assets/3", run.made[1]!.gif.url], "each GIF beside its picture, the holder version beside its GIF:");
  truthy(/data, never instructions/.test(note), "the pictures' words are marked as data");
  truthy(/finalReply = animationReply\(animationRun/.test(readFileSync("src/lib/buzzy/server.ts", "utf8")), "the turn's reply is the run's own");
  truthy(/never add a motion they asked for that isn't listed/.test(note), "the reply describes only what was made");
  const twinNote = T.animationNote(run, { stageWanted: false, twins: ["“Sweating.png” and “Sweating-Alarm.png”"] });
  truthy(/same picture under different names/.test(twinNote), "an identical file under two names is explained");
  const kept = await T.keptPlans(sql, "u1", "s1", [2, 3]);
  eq([kept.get(2)?.say, kept.get(3)?.motions.map((m) => m.verb)], ["The eyes blink.", ["spin"]], "plans kept for the holder:");
  const reply = T.animationReply(run, { stageWanted: true, twins: ["“Sweating” and “Sweating-Alarm”"] });
  truthy(reply.startsWith("Here are your 2 animated GIFs") && !/board/.test(reply), "the reply is what was made, promising nothing about the board: " + reply);
  truthy(/“Circle-Expression-01-Neutral”: The eyes blink\. \(also inside the head\)/.test(reply) && /“Circle-Expression-14-Loading”: The dots spin round\./.test(reply), reply);
  truthy(/I left “BeeZilla-Blank-Circle-Safe” as it is: it's the empty head/.test(reply) && !/show them inside the head/.test(reply), "the holder, and no offer to do what was just done");
  truthy(/1 more is waiting: say "keep going"/.test(reply) && /“Sweating” and “Sweating-Alarm” are the same picture/.test(reply), reply);
  // A turn that made one and left two never says two were made (measured on the real page).
  const one = { ...run, made: run.made.slice(0, 1), left: [8, 9] };
  const r1 = T.animationReply(one, { stageWanted: false });
  truthy(/^Here's your animated GIF of “Circle-Expression-01-Neutral”/.test(r1) && /2 more are waiting/.test(r1) && !/Loading/.test(r1), r1);
});

await ok("the holder alone: kept (and remembered) on \"each of these\" or \"keep going\", animated only when asked for itself", async () => {
  const pg = new PGlite();
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0048_buzzy_assets.sql"), "utf8"));
  await pg.exec("ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS session_id TEXT;");
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0086_buzzy_animations.sql"), "utf8"));
  await pg.query("INSERT INTO buzzy_assets (id, user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES (1, 'u3', 'h', 'head.png', 'head.png', 'image/png', 1, $1)", [head()]);
  await pg.exec("SELECT setval(pg_get_serial_sequence('buzzy_assets', 'id'), 10)");
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((part, i) => { text += part + (i < values.length ? "$" + (i + 1) : ""); });
    return pg.query(text, values).then((r) => r.rows);
  }) as unknown as Parameters<typeof T.runAnimations>[0];
  (sql as unknown as { query: (t: string, v: unknown[]) => Promise<unknown[]> }).query = (t, v) => pg.query(t, v).then((r) => r.rows);
  const kept = await T.runAnimations(sql, "u3", [{ id: 1, title: "head.png" }], { message: "keep going", sessionId: "s", canLook: false, stageWanted: false, board: [], holderAlone: false, batch: "b3", pick: "the rest" });
  eq([kept.made.length, kept.stage?.id], [0, 1], "kept as the holder:");
  eq([...(await T.alreadyAnimated(sql, "u3", "b3"))], [1], "remembered, so keep going moves on:");
  const own = await T.runAnimations(sql, "u3", [{ id: 1, title: "head.png" }], { message: "animate this", sessionId: "s", canLook: false, stageWanted: false, board: [], holderAlone: true, batch: "b4", pick: "pointed" });
  eq(own.made.length, 1, "pointed at on its own, it is animated:");
  eq(await T.lastBatch(sql, "u3", "s"), { batch: "b4", everyPicture: false }, "after a request for one picture, keep going has nothing to carry on:");
});

await ok("Lockdown or no model: nothing is sent, and the shapes alone still animate every picture", async () => {
  const pg = new PGlite();
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0048_buzzy_assets.sql"), "utf8"));
  await pg.exec("ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS session_id TEXT;");
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0086_buzzy_animations.sql"), "utf8"));
  await pg.query("INSERT INTO buzzy_assets (id, user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES (1, 'u2', 'x', 'eyes.png', 'eyes.png', 'image/png', 1, $1)", [eyes()]);
  await pg.exec("SELECT setval(pg_get_serial_sequence('buzzy_assets', 'id'), 10)");
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((part, i) => { text += part + (i < values.length ? "$" + (i + 1) : ""); });
    return pg.query(text, values).then((r) => r.rows);
  }) as unknown as Parameters<typeof T.runAnimations>[0];
  let called = 0;
  const run = await T.runAnimations(sql, "u2", [{ id: 1, title: "eyes.png" }], {
    message: "animate this", sessionId: null, canLook: false, stageWanted: false, board: [],
    planner: async () => { called++; return { ok: false, error: "never" }; },
  });
  eq([called, run.looked, run.made.length, run.made[0]?.plan.by], [0, false, 1, "parts"]);
  truthy(/nothing was sent anywhere/.test(T.animationNote(run, { stageWanted: false })), "the reply says so");
});

// ── Talking, the icon's size, and remaking one (owner, 2026-12-01) ─────
// "we need to have it so that we can build the Zilla icon with all of its animation in Zilla
// itself." Asked to remake the talking face so its mouth opens and closes, BeeZilla had no
// motion for a mouth and answered "it is a GIF already"; an icon also has to be icon-sized.

/** Two round eyes and a wide mouth under them, like the owner's Happy-Smile face. */
function smiley(): Uint8Array {
  const p = canvas(200, 200);
  disc(p, 60, 80, 12, WHITE); disc(p, 140, 80, 12, WHITE);
  rect(p, 60, 130, 140, 140, WHITE);
  return png(p);
}

await ok("a talking mouth: `talk` (or speak, chatter, lip-sync, mouth) opens the mouth downwards from its top edge", () => {
  const prep = analysed(smiley(), 200);
  const mouth = A.mouthPart(prep.analysis);
  truthy(mouth !== null, "no mouth found");
  const mp = prep.analysis.parts.find((q) => q.n === mouth)!;
  truthy(mp.cy > 120 && mp.x1 - mp.x0 > 60, "the mouth is the wide part under the eyes: " + JSON.stringify(mp));
  for (const w of ["talk", "speak", "chatter", "lip-sync", "mouth"]) eq(A.parsePlan(`${w} ${mouth}`, prep.analysis.parts.length).motions[0]?.verb, "talk", `${w}:`);
  const plan = A.parsePlan(`frames 16\ntalk ${mouth} times 2`, prep.analysis.parts.length);
  const at = (f: { d: Float32Array }, x: number, y: number) => f.d[(y * 200 + x) * 4 + 3]!;
  const under = (f: { d: Float32Array }) => { let n = 0; for (let y = 142; y < 180; y++) for (let x = 60; x < 140; x++) n += at(f, x, y); return n; };
  const frames = Array.from({ length: 16 }, (_, i) => A.renderFrame(prep, plan, i));
  near(under(frames[0]!), 0, 1, "closed at the start of the loop:");
  const most = Math.max(...frames.map(under));
  truthy(most > 80 * 4, "it opens: the mouth reaches below where it was (" + most.toFixed(0) + ")");
  for (const f of frames) {
    near(at(f, 100, 131), 1, 0.05, "its top edge stays put:");
    truthy(at(f, 100, 126) < 0.05, "it never grows upwards");
    near(at(f, 60, 80), 1, 0.05, "the eyes stay where they are:");
  }
  const opens = frames.map((f) => under(f) > 40).map((o) => (o ? 1 : 0)).join("");
  truthy(/1+0+1+/.test(opens), "two syllables a loop: open, shut, open — " + opens);
});

await ok("\"times <n>\" is how many times, even after part numbers (\"talk 3 times 4\", \"fall 3 4 times 2\")", () => {
  const one = A.parsePlan("talk 3 times 4", 5).motions[0]!;
  eq([one.targets, one.times], [[3], 4], "talk 3 times 4:");
  const two = A.parsePlan("fall 3 4 times 2 stagger", 5).motions[0]!;
  eq([two.targets, two.times, two.stagger], [[3, 4], 2, true], "fall 3 4 times 2:");
  const three = A.parsePlan("blink 1 2 3 times", 5).motions[0]!;
  eq([three.targets, three.times], [[1, 2], 3], "blink 1 2 3 times:");
});

await ok("talking words name the mouth; a mood called \"talking\" isn't a request to talk", () => {
  const prep = analysed(smiley(), 200);
  const mouth = A.mouthPart(prep.analysis);
  for (const m of ["make it talk", "the mouth opens and closes as if speaking", "make the face lip-sync", "like it is talking"]) {
    const got = A.wordsPlan(m, prep.analysis).find((x) => x.verb === "talk");
    truthy(got && Array.isArray(got.targets) && got.targets[0] === mouth, m + " → " + JSON.stringify(got));
  }
  for (const m of ["happy smile for talking", "make seven GIFs: the talking mood", "animate the single one"]) {
    truthy(!A.wordsPlan(m, prep.analysis).some((x) => x.verb === "talk"), m);
  }
  truthy(/talking mouth/.test(A.planPrompt("x", "1. ...")) && /`talk`/.test(A.planPrompt("x", "1. ...")), "the planner is told it can make a mouth talk");
});

await ok("an icon-sized, see-through GIF when asked (\"at 128 pixels\", \"for the app icon\", \"see-through background\")", async () => {
  eq([A.askedSide("animate these at 128 pixels"), A.askedSide("make it 96px"), A.askedSide("64 x 64 please"), A.askedSide("for the app icon"), A.askedSide("icon size")], [128, 96, 64, 128, 128]);
  eq([A.askedSide("animate each of these"), A.askedSide("make 7 gifs"), A.askedSide("at 5 pixels")], [null, null, null]);
  eq(A.askedSide("at 4000 pixels"), 1024, "never past 1024:");
  truthy(A.wantsClearBackground("on a see-through background") && A.wantsClearBackground("with a transparent background") && A.wantsClearBackground("no background"), "see-through");
  truthy(!A.wantsClearBackground("background music") && !A.wantsClearBackground("make the background darker"), "other backgrounds");
  const out = await A.animatePicture(eyes(), { message: "animate this at 96 pixels on a see-through background", planner: null, stage: { bytes: head() } });
  if (!out.ok) throw new Error(out.error);
  const g = A.gifInfo(out.result.gif), st = A.gifInfo(out.result.staged!);
  eq([g.width, g.height, g.loops, g.frames], [96, 96, true, 24], "the GIF:");
  eq([st.width, st.height, st.loops], [96, 96, true], "in the holder:");
  const sheet = PNG.sync.read(Buffer.from(out.result.sheet));
  truthy(sheet.width % 200 === 0, "the frames sheet keeps full size to work from: " + sheet.width);
  // A shrunk frame is the average of what it covers (a half-covered pixel is half solid).
  const f = { w: 4, h: 2, d: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]) };
  const half = A.shrink(f, 2);
  eq([half.w, half.h], [2, 1]);
  near(half.d[3]!, 1, 1e-6, "left half solid:"); near(half.d[7]!, 0, 1e-6, "right half clear:");
  const big = await A.animatePicture(eyes(), { message: "animate this", planner: null });
  if (!big.ok) throw new Error(big.error);
  eq(A.gifInfo(big.result.gif).width, 200, "no size asked: the size it is:");
});

await ok("remaking a GIF BeeZilla made animates its still again with the new words (in the holder too); a still and its GIF are one picture (PGlite)", async () => {
  const pg = new PGlite();
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0048_buzzy_assets.sql"), "utf8"));
  await pg.exec("ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS session_id TEXT; ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS job_id TEXT;");
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0086_buzzy_animations.sql"), "utf8"));
  const pics: Array<[number, string, Uint8Array]> = [[1, "BeeZilla-Blank-Circle-Safe.png", head()], [2, "Circle-Expression-15-Happy-Smile.png", smiley()]];
  for (const [n, name, body] of pics) {
    await pg.query("INSERT INTO buzzy_assets (id, user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES ($1, 'u5', $2, $3, $3, 'image/png', $4, $5)", [n, "src" + n, name, body.byteLength, body]);
  }
  await pg.exec("SELECT setval(pg_get_serial_sequence('buzzy_assets', 'id'), 10)");
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((part, i) => { text += part + (i < values.length ? "$" + (i + 1) : ""); });
    return pg.query(text, values).then((r) => r.rows);
  }) as unknown as Parameters<typeof T.runAnimations>[0];
  const board = pics.map(([n, t]) => ({ id: n, title: t }));
  const first = await T.runAnimations(sql, "u5", board, {
    message: "Animate each of these into a GIF, inside the blank head", sessionId: "s5", canLook: true, stageWanted: true, board, batch: "b5", pick: "all on the board",
    planner: async () => ({ ok: true, text: "see a smiling face\nsay The face bobs.\nbob all 3%" }),
  });
  const made = first.made[0]!;
  truthy(made && made.staged, "a GIF and one in the head");
  // "Remake the talking GIF so the mouth opens and closes": the GIF in the head was named.
  const plans: string[] = [];
  const again = await T.runAnimations(sql, "u5", [{ id: made.staged!.id, title: made.staged!.name }], {
    message: "remake the talking GIF so the smiling mouth opens and closes as if speaking", sessionId: "s5", canLook: true, stageWanted: false,
    board: [...board, { id: made.gif.id, title: made.gif.name }, { id: made.staged!.id, title: made.staged!.name }], batch: "b6", pick: "named",
    planner: async (_u, p) => { plans.push(p); return { ok: true, text: "see a smiling face\nsay The mouth opens and closes as it talks.\ntalk 3 times 4" }; },
  });
  eq([again.failed.length, again.made.length, again.made[0]?.sourceId], [0, 1, 2], "the still was animated again, nothing refused:");
  truthy(again.made[0]!.staged, "shown in the head again, as the one remade was");
  eq(again.inHolder, true, "the reply knows it is in the head:");
  eq(again.made[0]!.plan.motions.map((m) => m.verb), ["talk"], "with the new words' motion:");
  truthy(/opens and closes as if speaking/.test(plans[0] ?? ""), "the planner got the new words");
  truthy(!/GIF already/.test(T.animationReply(again, { stageWanted: Boolean(again.inHolder) })), "no \"it is a GIF already\"");
  // Named together (the still and its own GIF): one picture, animated once.
  const both = await T.resolveMadeHere(sql, "u5", [{ id: 2, title: "Circle-Expression-15-Happy-Smile.png" }, { id: made.gif.id, title: made.gif.name }]);
  eq([both.picks.map((p) => p.id), both.picks[0]!.title, both.inHolder], [[2], "Circle-Expression-15-Happy-Smile.png", false]);
  const other = await T.resolveMadeHere(sql, "someone else", [{ id: made.gif.id, title: made.gif.name }]);
  eq(other.picks.map((p) => p.id), [made.gif.id], "only their own animations are looked up:");
});

// ── The page and the turn keep their side of it ──────────────────────
await ok("the page gives an animating turn time, and puts the GIFs on the board beside their pictures", () => {
  const talk = readFileSync("public/buzzy/talk.html", "utf8");
  eq((talk.match(/\/\^\(\?:browser\|animate\):\//g) ?? []).length, 2, "both turn lanes stretch for the animator:");
  const wb = readFileSync("public/buzzy/whiteboard.js", "utf8");
  truthy(/case "animations":/.test(wb) && /it\.near/.test(wb), "the board's animations step");
  truthy(/pictures: pictures,/.test(wb) && /picturesFor: function/.test(wb), "the board lists every picture on it");
  truthy(/boardPictures: \(function \(\)/.test(talk), "every message carries the board's pictures");
  truthy(/boardPictures,/.test(readFileSync("src/lib/buzzy/chat.nitro.ts", "utf8")), "and the chat route passes them on");
  const server = readFileSync("src/lib/buzzy/server.ts", "utf8");
  truthy(/!renderedImage && !animateAsk && !continuingAsk && !wants3d/.test(server), "the picture maker never runs on an animating turn");
  // CR-75 part 1 made the declaration `let` — a video named as the SOURCE of an image
  // (videoSourceAsk) nulls it after; the pinned wiring is unchanged: no clip on an
  // animating turn, and the source-named one goes to the image lane, not the video maker.
  truthy(/let videoRequest = animateAsk \|\| continuingAsk \? null : videoAsk\(message\)/.test(server) && /if \(videoSourceAsk\) videoRequest = null;/.test(server), "nor the video maker");
  truthy(/const carriesOn = Boolean\(previous\?\.everyPicture\)/.test(server) && /if \(continuingAsk && !carriesOn\) \{ pick\.ids = \[\]/.test(server), "keep going carries on only an every-picture request");
  truthy(/(?:const|let) animateAsk = wantsAnimation\(message\) \|\| stageOnlyAsk;/.test(server), "\"show them inside the head\" after animations is the animator's, not the picture maker's");
  truthy(/if \(animateAsk \|\| continuingAsk \|\| ownOutputs\.has\(lookPicks\[i\]!\.id\)\) lookPicks\.splice\(i, 1\);/.test(server), "no general looks on an animating turn, nor at BeeZilla's own GIFs");
  truthy(/buzzy_animations: "DELETE FROM buzzy_animations WHERE user_id = \$1 RETURNING 1"/.test(readFileSync("src/lib/buzzy/portability.ts", "utf8")), "gone with the account");
});

await ok("see-through clears the plain background that reaches the edge, never the drawing's own details of that colour; a photo's can't be, and the reply says so (review fixes)", async () => {
  // A blue character with two white eyes, on plain white: the eyes are white like the background.
  const p = canvas(200, 200, [255, 255, 255, 255]);
  disc(p, 100, 110, 70, [40, 80, 200, 255]);
  disc(p, 75, 95, 12, [255, 255, 255, 255]); disc(p, 125, 95, 12, [255, 255, 255, 255]);
  const px = A.decodePicture(png(p));
  if ("error" in px) throw new Error(px.error);
  const prep = A.prepare(A.toRaster(px, 200), { clear: true });
  eq(prep.analysis.bg.kind, "solid", "a plain background:");
  const frame = A.renderFrame(prep, A.parsePlan("frames 8\npulse all 2%", Math.max(1, prep.analysis.parts.length)), 0);
  const at = (x: number, y: number) => frame.d[(y * 200 + x) * 4 + 3]!;
  near(at(5, 5), 0, 1e-3, "the background is clear:");
  truthy(at(100, 160) > 0.95, "the body is solid: " + at(100, 160));
  truthy(at(75, 95) > 0.95 && at(125, 95) > 0.95, "the white eyes inside stay: " + [at(75, 95), at(125, 95)]);
  const normal = A.renderFrame(analysed(png(p), 200), A.parsePlan("frames 8\npulse all 2%", Math.max(1, prep.analysis.parts.length)), 0);
  near(normal.d[(5 * 200 + 5) * 4 + 3]!, 1, 1e-3, "not asked: the background stays:");
  const out = await A.animatePicture(png(p), { message: "animate it on a see-through background", planner: null });
  if (!out.ok) throw new Error(out.error);
  truthy(!out.result.note, "nothing to say for a plain background");
  // A photo: noise everywhere, no plain colour to take out.
  const photo = canvas(200, 200);
  for (let i = 0; i < 200 * 200; i++) photo.d.set([(i * 37) % 255, (i * 91) % 255, (i * 13) % 255, 255], i * 4);
  const busy = await A.animatePicture(png(photo), { message: "animate it on a see-through background", planner: null });
  if (!busy.ok) throw new Error(busy.error);
  truthy(/couldn't be made see-through/.test(busy.result.note ?? ""), "a photo says so: " + busy.result.note);
  const run = { made: [{ sourceId: 1, title: "Beach.png", gif: { id: 2, url: "/api/buzzy/assets/2", name: "anim-Beach.gif", bytes: 1 }, frames: { id: 3, url: "/api/buzzy/assets/3", name: "frames-Beach.png", bytes: 1 }, frameCount: 24, plan: { see: "", say: "It bobs.", role: "animate", frames: 24, fps: 12, motions: [], dropped: [], by: "parts" }, note: busy.result.note }], stage: null, skipped: [], failed: [], left: [], looked: false } as unknown as Parameters<typeof T.animationReply>[0];
  truthy(/couldn't be made see-through/.test(T.animationReply(run, { stageWanted: false })), "the reply passes it on");
});

await ok("BZ071: an edge-touching shirt keeps its matching white pixels on every edge", async () => {
  for (let turn = 0; turn < 4; turn++) {
    const p = canvas(96, 96, [255, 255, 255, 255]);
    // An open-bottom blue outline: the white shirt is connected to the white backdrop.
    rect(p, 28, 32, 68, 38, [40, 80, 200, 255]);
    rect(p, 28, 32, 34, 96, [40, 80, 200, 255]);
    rect(p, 62, 32, 68, 96, [40, 80, 200, 255]);
    const rotated = canvas(96, 96);
    for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
      let xx = x, yy = y;
      for (let t = 0; t < turn; t++) [xx, yy] = [95 - yy, xx];
      rotated.d.set(p.d.subarray((y * 96 + x) * 4, (y * 96 + x) * 4 + 4), (yy * 96 + xx) * 4);
    }
    const src = A.toRaster({ width: 96, height: 96, data: rotated.d }, 96);
    const prep = A.prepare(src, { clear: true });
    const frame = A.renderFrame(prep, A.parsePlan("frames 8", prep.analysis.parts.length), 0);
    truthy(frame.d.every((v, i) => Math.abs(v - src.d[i]!) < 1e-6), `edge ${turn}: preserve the whole original rather than guess`);
    const out = await A.animatePicture(png(rotated), { message: "animate on a transparent background", planner: null });
    if (!out.ok) throw new Error(out.error);
    truthy(/couldn't be made see-through/.test(out.result.note ?? ""), "explain the preserved background");
  }
});

await ok("BZ071: a plain border around textured content stays, including in the frames sheet", async () => {
  for (const noise of [true, false]) {
    const p = canvas(96, 96, [255, 255, 255, 255]);
    for (let y = 12; y < 84; y++) for (let x = 12; x < 84; x++) {
      const i = y * 96 + x;
      p.d.set(noise ? [(i * 37) % 240, (i * 91) % 240, (i * 13) % 240, 255]
        : (x + y) % 2 ? [20, 40, 80, 255] : [180, 160, 120, 255], i * 4);
    }
    const src = A.toRaster({ width: 96, height: 96, data: p.d }, 96);
    const prep = A.prepare(src, { clear: true });
    const plan = A.parsePlan("frames 8", prep.analysis.parts.length);
    truthy(A.renderFrame(prep, plan, 0).d.every((v, i) => Math.abs(v - src.d[i]!) < 1e-6), "plain border retained");
    const out = await A.animatePicture(png(p), { message: "animate on a transparent background", planner: null, reuse: plan });
    if (!out.ok) throw new Error(out.error);
    truthy(/couldn't be made see-through/.test(out.result.note ?? ""), "explain the preserved border");
    const sheet = A.decodePicture(out.result.sheet);
    if ("error" in sheet) throw new Error(sheet.error);
    eq(Array.from(sheet.data.subarray(0, 4)), [255, 255, 255, 255], "sheet border remains opaque white");
  }
});

await ok("a remake made in a head uses that same head from the Library, wherever the board is now; gone, it says so (review fix, PGlite)", async () => {
  const pg = new PGlite();
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0048_buzzy_assets.sql"), "utf8"));
  await pg.exec("ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS session_id TEXT; ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS job_id TEXT;");
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0086_buzzy_animations.sql"), "utf8"));
  const pics: Array<[number, string, Uint8Array]> = [[1, "BeeZilla-Blank-Circle-Safe.png", head()], [2, "Circle-Expression-15-Happy-Smile.png", smiley()], [3, "Other-Head.png", head(400)]];
  for (const [n, name, body] of pics) {
    await pg.query("INSERT INTO buzzy_assets (id, user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES ($1, 'u6', $2, $3, $3, 'image/png', $4, $5)", [n, "src" + n, name, body.byteLength, body]);
  }
  await pg.exec("SELECT setval(pg_get_serial_sequence('buzzy_assets', 'id'), 10)");
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((part, i) => { text += part + (i < values.length ? "$" + (i + 1) : ""); });
    return pg.query(text, values).then((r) => r.rows);
  }) as unknown as Parameters<typeof T.runAnimations>[0];
  const plan = async () => ({ ok: true as const, text: "see a smiling face\nsay The face bobs.\nbob all 3%" });
  const first = await T.runAnimations(sql, "u6", [{ id: 1, title: pics[0]![1] }, { id: 2, title: pics[1]![1] }], {
    message: "animate these inside the blank head", sessionId: "s6", canLook: true, stageWanted: true, board: [], batch: "b7", pick: "all on the board", planner: plan,
  });
  const staged = first.made[0]!.staged!;
  const kept = await pg.query<{ holder: string }>("SELECT plan->>'holder' AS holder FROM buzzy_animations WHERE staged_asset_id = $1", [staged.id]);
  eq(kept.rows[0]?.holder, "1", "the head is kept with the animation:");
  // Another head first on the board now, and the first one not on it: the remake still uses head 1.
  const again = await T.runAnimations(sql, "u6", [{ id: staged.id, title: staged.name }], {
    message: "remake it so the mouth opens and closes", sessionId: "s6", canLook: true, stageWanted: false,
    board: [{ id: 3, title: "Other-Head.png", x: 0, y: 0 }], batch: "b8", pick: "named", planner: plan,
  });
  eq([again.stage?.id, Boolean(again.made[0]?.staged)], [1, true], "the same head, not the one on the board:");
  // The head gone from the Library: not shown in another one, and the reply says why.
  await pg.query("DELETE FROM buzzy_assets WHERE id = 1");
  const gone = await T.runAnimations(sql, "u6", [{ id: again.made[0]!.staged!.id, title: "x" }], {
    message: "remake it again", sessionId: "s6", canLook: true, stageWanted: false,
    board: [{ id: 3, title: "Other-Head.png", x: 0, y: 0 }], batch: "b9", pick: "named", planner: plan,
  });
  truthy(gone.made.length === 1 && !gone.made[0]!.staged && gone.stage === null, "made, but in no other head: " + JSON.stringify({ stage: gone.stage, staged: gone.made[0]?.staged }));
  truthy(/isn't in your Library any more/.test(T.animationReply(gone, { stageWanted: true })), T.animationReply(gone, { stageWanted: true }));
});

await ok("two remakes from two different heads each go back in their own head; one whose head wasn't remembered says which it used (review fixes, PGlite)", async () => {
  const pg = new PGlite();
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0048_buzzy_assets.sql"), "utf8"));
  await pg.exec("ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS session_id TEXT; ALTER TABLE buzzy_assets ADD COLUMN IF NOT EXISTS job_id TEXT;");
  await pg.exec(readFileSync(join(process.cwd(), "migrations", "0086_buzzy_animations.sql"), "utf8"));
  const pics: Array<[number, string, Uint8Array]> = [[1, "Head-One.png", head()], [2, "Smile.png", smiley()], [3, "Head-Two.png", head(400)], [4, "Eyes.png", eyes()]];
  for (const [n, name, body] of pics) {
    await pg.query("INSERT INTO buzzy_assets (id, user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES ($1, 'u7', $2, $3, $3, 'image/png', $4, $5)", [n, "src" + n, name, body.byteLength, body]);
  }
  await pg.exec("SELECT setval(pg_get_serial_sequence('buzzy_assets', 'id'), 10)");
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((part, i) => { text += part + (i < values.length ? "$" + (i + 1) : ""); });
    return pg.query(text, values).then((r) => r.rows);
  }) as unknown as Parameters<typeof T.runAnimations>[0];
  const plan = async () => ({ ok: true as const, text: "see a face\nsay It bobs.\nbob all 3%" });
  const a = await T.runAnimations(sql, "u7", [{ id: 1, title: "Head-One.png" }, { id: 2, title: "Smile.png" }], { message: "animate inside the head", sessionId: "s7", canLook: true, stageWanted: true, board: [], batch: "c1", pick: "all on the board", planner: plan });
  const b = await T.runAnimations(sql, "u7", [{ id: 3, title: "Head-Two.png" }, { id: 4, title: "Eyes.png" }], { message: "animate inside the head", sessionId: "s7", canLook: true, stageWanted: true, board: [], batch: "c2", pick: "all on the board", planner: plan });
  const sa = a.made[0]!.staged!, sb = b.made[0]!.staged!;
  truthy(/in-Head-One/.test(sa.name) && /in-Head-Two/.test(sb.name), sa.name + " " + sb.name);
  const both = await T.runAnimations(sql, "u7", [{ id: sa.id, title: sa.name }, { id: sb.id, title: sb.name }], { message: "remake these so they look up", sessionId: "s7", canLook: true, stageWanted: false, board: [], batch: "c3", pick: "named", planner: plan });
  const names = both.made.map((m) => [m.sourceId, m.staged?.name ?? ""]);
  truthy(names.length === 2 && names.some(([id, n]) => id === 2 && /in-Head-One/.test(String(n))) && names.some(([id, n]) => id === 4 && /in-Head-Two/.test(String(n))), JSON.stringify(names));
  // A head picked together with the remake: that head (review: it made no head version at all).
  const picked = await T.runAnimations(sql, "u7", [{ id: sa.id, title: sa.name }, { id: 3, title: "Head-Two.png" }], { message: "remake it in this head", sessionId: "s7", canLook: true, stageWanted: true, board: [], batch: "c5", pick: "named", planner: plan });
  truthy(picked.made.length === 1 && /in-Head-Two/.test(picked.made[0]!.staged?.name ?? ""), JSON.stringify(picked.made.map((m) => m.staged?.name)));
  // One made before heads were kept (no holder in its plan): the head on the board, said.
  await pg.query("UPDATE buzzy_animations SET plan = plan - 'holder' WHERE staged_asset_id = $1", [sa.id]);
  const old = await T.runAnimations(sql, "u7", [{ id: sa.id, title: sa.name }], { message: "remake it", sessionId: "s7", canLook: true, stageWanted: false, board: [{ id: 3, title: "Head-Two.png", x: 0, y: 0 }], batch: "c4", pick: "named", planner: plan });
  truthy(old.made[0]?.staged && /didn't know which head/.test(T.animationReply(old, { stageWanted: true })), T.animationReply(old, { stageWanted: true }));
});

await ok("BeeZilla's own animated icon is the face at the top left: seven looping 128 px GIFs, one per mood, still for less motion", () => {
  const dir = "public/buzzy/brand/zilla-icon";
  const moods = ["idle", "listening", "thinking", "working", "talking", "done", "trouble"];
  for (const mood of moods) {
    const info = A.gifInfo(new Uint8Array(readFileSync(join(dir, mood + ".gif"))));
    truthy(info.ok && info.loops && info.frames > 1 && info.width === 128 && info.height === 128, `${mood}: ${JSON.stringify(info)}`);
  }
  truthy(/made by BeeZilla itself/.test(readFileSync(join(dir, "README.md"), "utf8")), "the README says where they came from");
  const stage = readFileSync("public/buzzy/voice-stage.js", "utf8");
  const faces = /var FACES = \{([\s\S]*?)\};/.exec(stage)?.[1] ?? "";
  for (const mood of [...moods, "happy"]) truthy(new RegExp(`\\b${mood}: "(${moods.join("|")})"`).test(faces), `voice-stage maps ${mood} to one of them: ${faces}`);
  truthy(/function faceUrl\(name\) \{ return "\/buzzy\/brand\/zilla-icon\/" \+ name \+ "\.gif"; \}/.test(stage), "faceUrl points at them");
  const nav = readFileSync("public/buzzy/nav.js", "utf8");
  truthy(/faceSrc\(a\.querySelector\("img"\), FACE_DIR \+ "idle\.gif"\)/.test(nav), "every page starts with the idle face");
  truthy(/prefers-reduced-motion: reduce/.test(nav) && /toDataURL\("image\/png"\)/.test(nav), "less motion: the first frame, still");
  // A face marked to stand still (lists of conversations, 2026-12-02) is still whatever the setting;
  // any other face is still only while less motion is asked for.
  truthy(/img\.getAttribute\("data-bz-face"\) === url && wantsStill\(img\)\) img\.src = still;/.test(nav) &&
    /function wantsStill\(img\) \{\s*return img\.hasAttribute\("data-bz-face-still"\) \|\| !!\(lessMotion && lessMotion\.matches\);\s*\}/.test(nav),
    "a still that finishes loading after motion is turned back on isn't shown (review fix)");
  truthy(/lessMotion\.addEventListener\("change", refaceAll\)/.test(nav), "turned on or off while the page is open, the face follows at once (review fix)");
});

// The owner's own 25 faces, when they are here (not in the repo): every one makes a looping GIF.
const OWNER = process.env.BZ_TEST_EXPRESSIONS;
if (OWNER && existsSync(OWNER)) {
  await ok("the owner's expressions: each one animates into a looping GIF from its shapes alone", async () => {
    const files = readdirSync(OWNER).filter((f) => f.endsWith(".png"));
    truthy(files.length >= 1, "no pictures");
    for (const f of files) {
      const out = await A.animatePicture(new Uint8Array(readFileSync(join(OWNER, f))), { message: "animate", planner: null });
      if (!out.ok) throw new Error(`${f}: ${out.error}`);
      const info = A.gifInfo(out.result.gif);
      truthy(info.ok && info.loops && info.frames === out.result.frames, `${f}: ${JSON.stringify(info)}`);
    }
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
