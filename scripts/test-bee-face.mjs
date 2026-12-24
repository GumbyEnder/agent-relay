// BeeZilla has one face, and the settings panel keeps its rows apart (owner, 2026-12-02):
//   "Your AI key touches log out. That should be spaced properly."
//   "the Beezilla logo on the top left and the Beezilla … in the logo itself on the right of it,
//    those should be the same, and both should be animated properly."
//   "the eyes that go up and down, they are too far apart. They should be slightly closer
//    together. It should be a little bit of black gap on each side."
//
// A guard that needs no browser, so CI can run it. The picture itself is
// scripts/probe-bee-face.mjs (a real browser: the strip and the top left, a mood on both, another
// agent, the gear panel on a desktop and a phone, the phone tab, less motion).
//
//   1. The gear panel: a row under a row keeps 12px from it, and a button or link in a row keeps
//      its words on one line (flex: 0 0 auto; white-space: nowrap) while the words beside it wrap.
//   2. agents.js draws BeeZilla with the top-left face (brand/zilla-icon), never with the old
//      still picture: the strip and BeeZilla's panel animated (beeFace), lists standing still
//      (beeStill), the phone tab animated; voice-stage.js tells the strip when the face changes
//      mood; nav.js keeps a face marked data-bz-face-still still.
//   3. The four faces with eyes (idle, listening, talking, trouble) are 128 px looping GIFs whose
//      eyes leave black on both sides of the screen: measured on the first frame against the
//      blank head's screen (x 32–95 of 128).
//
//   usage: node scripts/test-bee-face.mjs
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (f) => readFileSync(path.join(root, f), "utf8");
let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// ── 1. the gear panel ─────────────────────────────────────────────────────────────────────
const nav = read("public/buzzy/nav.js");
check("a settings row under another row keeps 12px from it",
  /"#bzSettings \.bzs-name \+ \.bzs-row,#bzSettings \.bzs-email \+ \.bzs-row,#bzSettings \.bzs-row \+ \.bzs-row\{margin-top:12px\}"/.test(nav));
check("a settings button or link keeps its words on one line",
  /"#bzSettings \.bzs-row > \.bzs-btn,#bzSettings \.bzs-row > a\.bzs-link\{flex:0 0 auto;white-space:nowrap\}"/.test(nav));
check("the words beside it may wrap instead", /"#bzSettings \.bzs-row > \.bzs-muted\{flex:1 1 auto;min-width:0\}"/.test(nav));
check("Log out and Your AI key are still two rows of the Account section",
  /data-bzs="signout">Log out<\/button>',\s*"<\/div>",[\s\S]{0,200}'<div class="bzs-row"><span class="bzs-muted">[^<]*<\/span>',\s*'<button type="button" class="bzs-btn" data-bzs="aikey">Your AI key<\/button><\/div>'/.test(nav));

// ── 2. one face ───────────────────────────────────────────────────────────────────────────
const agents = read("public/buzzy/agents.js");
const avatarFn = agents.slice(agents.indexOf("function avatar("), agents.indexOf("function sizeOf("));
check("the strip draws BeeZilla with the top-left face", /isBz\(a\)\)\s*\{[\s\S]*still \? beeStill\((\w+)\) : beeFace\(\1\)/.test(avatarFn), avatarFn.slice(0, 200));
check("a list of conversations draws BeeZilla standing still", /var av = avatar\(a, px, true\);/.test(agents));
check("the phone tab is BeeZilla's face too", /tab\.appendChild\(beeFace\(el\("img"/.test(agents));
check("no BeeZilla picture in agents.js is the old still head except the fallback for other agents",
  (agents.match(/\/buzzy\/zillas\/bee\.webp/g) || []).length === 3, String((agents.match(/\/buzzy\/zillas\/bee\.webp/g) || []).length));
check("the face follows the top-left one while you talk to BeeZilla, and rests (idle) while you talk to another agent",
  /if \(!root\.hasAttribute\("data-bz-agent"\)\) \{[\s\S]{0,260}return now;[\s\S]{0,40}\}\s*return dir \+ "idle\.gif";/.test(agents));
check("switching agents repaints BeeZilla's face (both ways)", (agents.match(/syncBeeFaces\(\);/g) || []).length >= 2);
const voice = read("public/buzzy/voice-stage.js");
check("a new mood at the top left reaches the strip", /window\.BeeZillaAgents\.syncBeeFaces\(\)/.test(voice));
check("nav.js keeps a face marked to stand still, still", /img\.hasAttribute\("data-bz-face-still"\)/.test(nav));
// Memory's chips draw each Zilla through BeeZillaAgents.pic(), which keeps BeeZilla on the still face.
check("Memory's 'Works here' draws BeeZilla with the same face",
  /window\.BeeZillaAgents\.pic\(w, 24\)/.test(read("public/buzzy/brain.js")) &&
  /function pic\(who, px\)[\s\S]{0,600}beeStill\(img\)/.test(read("public/buzzy/agents.js")));
check("the face is drawn as tall as the other Zillas in their boxes",
  /img\[data-bz-bee-face\], img\[data-bz-bee-still\] \{ transform: scale\(1\.3\); \}/.test(read("public/buzzy/agents.css")));

// ── 3. the eyes ───────────────────────────────────────────────────────────────────────────
// A small GIF reader: every frame is decoded (interlaced rows put back in order) and laid on the
// picture as a browser shows it (see-through pixels, and each frame's disposal: leave it, clear it,
// or put back what was there), so "it moves" compares what is seen, not how it was coded.
function lzw(minCode, data) {
  const clear = 1 << minCode, eoi = clear + 1;
  let size = minCode + 1, dict = [], out = [], prev = null, bit = 0;
  const reset = () => { dict = []; for (let i = 0; i < clear; i++) dict[i] = [i]; dict[clear] = []; dict[eoi] = null; size = minCode + 1; prev = null; };
  reset();
  for (;;) {
    let code = 0;
    for (let i = 0; i < size; i++, bit++) code |= ((data[bit >> 3] >> (bit & 7)) & 1) << i;
    if (code === clear) { reset(); continue; }
    if (code === eoi || bit > data.length * 8) break;
    let entry = dict[code];
    if (!entry) entry = prev.concat([prev[0]]);
    out.push(...entry);
    if (prev) { dict.push(prev.concat([entry[0]])); if (dict.length === 1 << size && size < 12) size++; }
    prev = entry;
  }
  return out;
}
// Row y of an interlaced image comes in four passes: every 8th from 0, every 8th from 4, every 4th
// from 2, every 2nd from 1.
function interlacedRows(h) {
  const rows = [];
  for (const [from, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = from; y < h; y += step) rows.push(y);
  return rows;
}
function readGif(buf) {
  const w = buf.readUInt16LE(6), h = buf.readUInt16LE(8);
  let p = 13;
  let palette = null;
  if (buf[10] & 0x80) { const n = 3 * 2 ** ((buf[10] & 7) + 1); palette = buf.subarray(p, p + n); p += n; }
  let control = { transparent: -1, disposal: 0 };
  let loops = false;
  const canvas = new Uint8Array(w * h * 4);   // what is on show, see-through to begin with
  let first = null;
  const prints = [];
  while (p < buf.length) {
    const tag = buf[p++];
    if (tag === 0x3b) break;
    if (tag === 0x21) {
      const label = buf[p++];
      if (label === 0xf9) control = { transparent: buf[p + 1] & 1 ? buf[p + 4] : -1, disposal: (buf[p + 1] >> 2) & 7 };
      if (label === 0xff && buf.subarray(p + 1, p + 12).toString("ascii") === "NETSCAPE2.0") loops = true;
      while (buf[p]) p += buf[p] + 1;
      p++;
    } else if (tag === 0x2c) {
      const ix = buf.readUInt16LE(p), iy = buf.readUInt16LE(p + 2), iw = buf.readUInt16LE(p + 4), ih = buf.readUInt16LE(p + 6);
      const packed = buf[p + 8];
      p += 9;
      let pal = palette;
      if (packed & 0x80) { const n = 3 * 2 ** ((packed & 7) + 1); pal = buf.subarray(p, p + n); p += n; }
      const rows = packed & 0x40 ? interlacedRows(ih) : Array.from({ length: ih }, (_, y) => y);
      const minCode = buf[p++];
      const data = [];
      while (buf[p]) { for (let i = 1; i <= buf[p]; i++) data.push(buf[p + i]); p += buf[p] + 1; }
      p++;
      const out = lzw(minCode, data);
      const before = control.disposal === 3 ? canvas.slice() : null;
      for (let r = 0; r < ih; r++) for (let x = 0; x < iw; x++) {
        const c = out[r * iw + x], cx = ix + x, cy = iy + rows[r];
        if (c === undefined || c === control.transparent || cx >= w || cy >= h) continue;
        const o = (cy * w + cx) * 4;
        canvas[o] = pal[c * 3]; canvas[o + 1] = pal[c * 3 + 1]; canvas[o + 2] = pal[c * 3 + 2]; canvas[o + 3] = 255;
      }
      const shown = canvas.slice();
      if (!first) first = shown;
      prints.push(createHash("sha1").update(shown).digest("hex"));
      if (control.disposal === 2) {
        for (let y = iy; y < Math.min(h, iy + ih); y++) canvas.fill(0, (y * w + ix) * 4, (y * w + Math.min(w, ix + iw)) * 4);
      } else if (before) canvas.set(before);
      control = { transparent: -1, disposal: 0 };
    } else throw new Error("not a GIF block at byte " + (p - 1));
  }
  if (!first) throw new Error("no image in the GIF");
  return { w, h, px: first, loops, frames: prints.length, different: new Set(prints).size };
}
for (const mood of ["idle", "listening", "talking", "trouble"]) {
  const f = readGif(readFileSync(path.join(root, "public/buzzy/brand/zilla-icon", mood + ".gif")));
  check(`${mood}.gif is a 128 px looping GIF`, f.w === 128 && f.h === 128 && f.loops, `${f.w}x${f.h} loops ${f.loops}`);
  check(`${mood}.gif moves (12 frames or more, not all the same)`, f.frames >= 12 && f.different >= 2, `${f.frames} frames, ${f.different} different`);
  // The eyes' rows (64–84 of 128; the glass's glare sits above them, the mouth below): the
  // leftmost and rightmost bright pixel inside the screen are the eyes' outer edges.
  let left = 999, right = -1;
  for (let y = 64; y <= 84; y++) for (let x = 34; x <= 93; x++) {
    const o = (y * 128 + x) * 4;
    if (f.px[o + 3] && Math.min(f.px[o], f.px[o + 1], f.px[o + 2]) > 200) { left = Math.min(left, x); right = Math.max(right, x); }
  }
  // The black screen spans x 33–94 at those rows. Before the eyes moved, their outer edges were at
  // x 41–43 and 84–85 (8–10 px of black); moved in, they are at 44–45 and 81–83: at least 11 px.
  check(`${mood}: the eyes leave black on both sides of the screen (11 px or more)`, right > left && left >= 44 && right <= 83, `eyes x ${left}–${right}`);
}

console.log(failed ? `\n${failed} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
process.exit(failed ? 1 : 0);
