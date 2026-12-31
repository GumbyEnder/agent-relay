#!/usr/bin/env node
/**
 * Search-result icons: one inline SVG per kind, all the same regular hexagon, no letters.
 *
 * The owner asked for "a specific icon for each type ... fit with the hexagonal theme ... simple
 * ... the interface will likely be translated". Letters (W, E, P, PDF) and Unicode glyphs
 * (a paperclip, an arrow) do not translate and may not exist in the viewer's font, so every icon
 * is drawn by one function, iconSvg(), over a shared hexagon frame, tinted by a CSS class.
 *
 * Pins the contract in browse.js / browse.css (no browser in CI):
 *   1. The icon map holds no letter or Unicode-entity icons, and no glyph touches the hexagon frame.
 *   2. Every result type used in browse.js maps to a glyph AND a place, and iconSvg() draws it on
 *      the regular pointy-top hexagon frame.
 *   3. Every place has a colour class in browse.css.
 *   4. TAB_PLACEHOLDERS covers the six tabs (the wording itself: test-search-placeholder.mjs).
 *   5. historyAll (the "Show everything" escape hatch) is gone: the server filters now.
 *   6. Music rows carry their type icon too, and every visit's search starts on the All chip.
 *   7. Picture tiles carry their type icon too, and a long title shows up to four lines.
 */
import fs from "node:fs";

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log("PASS  " + name);
  else { failed++; console.log("FAIL  " + name + (detail ? " — " + detail : "")); }
}

const browse = fs.readFileSync("public/buzzy/browse.js", "utf8");
const css = fs.readFileSync("public/buzzy/browse.css", "utf8");

// The glyph map: from "var GLYPH = {" to its closing "};".
const glyphM = browse.match(/var GLYPH = \{([\s\S]*?)\n {2}\};/);
ok("browse.js has a GLYPH map", !!glyphM);
const glyphSrc = glyphM ? glyphM[1] : "";
const glyphs = {};
// A glyph may start from a shared outline (word: PAGE + '...'), so those names are read too.
const shared = {};
for (const m of browse.matchAll(/^ {2}var ([A-Z]+) = '([^']*)';/gm)) shared[m[1]] = m[2];
const unresolved = [];
for (const m of glyphSrc.matchAll(/^\s*(\w+):\s*(?:'([^']*)'|(\w+) \+ '([^']*)'|(\w+),)/gm)) {
  const name = m[3] ?? m[5];
  if (name != null && shared[name] == null) unresolved.push(m[1] + " uses " + name);
  glyphs[m[1]] = m[2] ?? (shared[name] ?? "") + (m[4] ?? "");
}
ok("every shared outline a glyph uses is found", unresolved.length === 0, unresolved.join(", "));
const kinds = Object.keys(glyphs);
ok("the glyph map is not empty", kinds.length >= 12, kinds.join(","));

// 1. No letters or entities as icons: no text nodes inside any glyph, no entity, no non-ASCII.
const textNode = /<\/?[a-z]+[^>]*>\s*[A-Za-z0-9&#]/; // markup directly followed by text
ok("no glyph contains a text node (letters, PDF, digits)", !kinds.some((k) => textNode.test(glyphs[k])) && !/<text\b/i.test(glyphSrc));
ok("no glyph holds an HTML or Unicode entity", !/&#?\w+;/.test(glyphSrc) && ![...glyphSrc].some((ch) => ch.codePointAt(0) > 0x7f));
ok("no result icon is a text span any more (every .bz-ico is an <svg>)", !/<span class="bz-ico/.test(browse) && !/&#(9638|9835|9671|128206|9673|8230);/.test(browse));
ok("every glyph is inline SVG shapes (path, rect, circle, ellipse only)",
  kinds.every((k) => !/<(?!\/?(path|rect|circle|ellipse)\b)[a-z]/i.test(glyphs[k])));
// No glyph touches the frame. Every outline is walked point by point (arcs and curves too), and
// its nearest point must sit further inside the hexagon's edge than half the frame's stroke plus
// half the glyph's stroke, both read from browse.css.
function pathPoints(d) {
  const pts = [], toks = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) || [];
  let i = 0, cmd = "", x = 0, y = 0, sx = 0, sy = 0, lx = 0, ly = 0;
  const n = () => Number(toks[i++]);
  const cubic = (x1, y1, x2, y2, x3, y3) => {
    for (let k = 1; k <= 48; k++) {
      const t = k / 48, u = 1 - t;
      pts.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]);
    }
    lx = x2; ly = y2; x = x3; y = y3;
  };
  const arc = (rx, ry, deg, large, sweep, x2, y2) => { // SVG 1.1 F.6.5: endpoints to centre
    const p = (deg * Math.PI) / 180, c = Math.cos(p), s = Math.sin(p);
    rx = Math.abs(rx); ry = Math.abs(ry);
    const x1p = (c * (x - x2) + s * (y - y2)) / 2, y1p = (-s * (x - x2) + c * (y - y2)) / 2;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const f = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p) / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
    const cxp = (f * rx * y1p) / ry, cyp = (-f * ry * x1p) / rx;
    const cx = c * cxp - s * cyp + (x + x2) / 2, cy = s * cxp + c * cyp + (y + y2) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    for (let k = 1; k <= 96; k++) {
      const t = t1 + (dt * k) / 96;
      pts.push([c * rx * Math.cos(t) - s * ry * Math.sin(t) + cx, s * rx * Math.cos(t) + c * ry * Math.sin(t) + cy]);
    }
    x = x2; y = y2;
  };
  while (i < toks.length) {
    if (/^[A-Za-z]$/.test(toks[i])) cmd = toks[i++];
    const C = cmd.toUpperCase(), ox = cmd === C ? 0 : x, oy = cmd === C ? 0 : y;
    if (C === "Z") { x = sx; y = sy; pts.push([x, y]); continue; }
    if (C === "M" || C === "L") { x = ox + n(); y = oy + n(); if (C === "M") { sx = x; sy = y; cmd = cmd === C ? "L" : "l"; } }
    else if (C === "H") x = ox + n();
    else if (C === "V") y = oy + n();
    else if (C === "C") { const a = ox + n(), b = oy + n(), c2 = ox + n(), d2 = oy + n(); cubic(a, b, c2, d2, ox + n(), oy + n()); }
    else if (C === "S") { const a = 2 * x - lx, b = 2 * y - ly, c2 = ox + n(), d2 = oy + n(); cubic(a, b, c2, d2, ox + n(), oy + n()); }
    else if (C === "A") { const r1 = n(), r2 = n(), deg = n(), large = n(), sweep = n(); arc(r1, r2, deg, large, sweep, ox + n(), oy + n()); }
    else throw new Error("the icon test cannot read the path command " + cmd);
    pts.push([x, y]);
  }
  return pts;
}
function glyphPoints(svg) {
  const pts = [], num = (el, a) => { const m = el.match(new RegExp("\\s" + a + '="([-\\d.]+)"')); return m ? Number(m[1]) : null; };
  for (const el of svg.match(/<(path|rect|circle|ellipse)\b[^>]*>/g) || []) {
    const t = el.match(/^<(\w+)/)[1];
    if (t === "path") pts.push(...pathPoints(el.match(/\sd="([^"]*)"/)[1]));
    else if (t === "rect") { const x = num(el, "x") ?? 0, y = num(el, "y") ?? 0, w = num(el, "width"), h = num(el, "height"); pts.push([x, y], [x + w, y], [x, y + h], [x + w, y + h]); }
    else {
      const cx = num(el, "cx"), cy = num(el, "cy"), rx = num(el, "r") ?? num(el, "rx"), ry = num(el, "r") ?? num(el, "ry");
      for (let k = 0; k < 96; k++) pts.push([cx + rx * Math.cos((k * Math.PI) / 48), cy + ry * Math.sin((k * Math.PI) / 48)]);
    }
  }
  return pts;
}
const HEX_XY = [[12, 1], [21.526, 6.5], [21.526, 17.5], [12, 23], [2.474, 17.5], [2.474, 6.5]];
const insideBy = ([px, py]) => Math.min(...HEX_XY.map(([ax, ay], k) => {
  const [bx, by] = HEX_XY[(k + 1) % 6];
  return ((py - ay) * (bx - ax) - (px - ax) * (by - ay)) / Math.hypot(bx - ax, by - ay);
}));
const strokeOf = (sel) => { const m = css.match(new RegExp(sel.replace(/\./g, "\\.") + "\\s*\\{[^}]*stroke-width:\\s*([\\d.]+)")); return m ? Number(m[1]) : NaN; };
const clearance = strokeOf(".bz-ico-frame") / 2 + strokeOf(".bz-ico-glyph") / 2;
ok("the frame and glyph stroke widths are read from browse.css", clearance > 0, String(clearance));
const nearest = Object.fromEntries(kinds.map((k) => { const p = glyphPoints(glyphs[k]); return [k, p.length ? +Math.min(...p.map(insideBy)).toFixed(2) : -1]; }));
ok("no glyph touches the hexagon frame (every outline walked, arcs and curves too)", kinds.every((k) => nearest[k] > clearance), JSON.stringify(nearest));

// 2. Every type maps to an SVG with the regular hexagon frame.
const HEX = "12,1 21.526,6.5 21.526,17.5 12,23 2.474,17.5 2.474,6.5";
ok("the frame is the regular pointy-top hexagon", browse.includes('var HEX_POINTS = "' + HEX + '"'));
const fnM = browse.match(/function iconSvg\(kind\) \{([\s\S]*?)\n {2}\}/);
ok("iconSvg() draws an <svg> with the frame polygon, aria-hidden, viewBox 0 0 24 24",
  !!fnM && /<svg class="bz-ico/.test(fnM[1]) && /viewBox="0 0 24 24"/.test(fnM[1]) && /aria-hidden="true"/.test(fnM[1]) && /<polygon class="bz-ico-frame" points="' \+ HEX_POINTS/.test(fnM[1]));
ok("the frame has no text and the SVG carries no letters", !!fnM && !/<text/.test(fnM[1]));

const tabM = browse.match(/var ICON_TAB = \{([\s\S]*?)\n {2}\};/);
const iconTab = {};
if (tabM) for (const m of tabM[1].matchAll(/(\w+):\s*"(\w+)"/g)) iconTab[m[1]] = m[2];
// Every `icon: "x"` the code can produce: result rows plus fileKind()/docKind() returns.
const used = new Set([...browse.matchAll(/\bicon:\s*"(\w+)"/g)].map((m) => m[1]));
ok("result rows use at least the 12 expected kinds", used.size >= 12, [...used].join(","));
ok("every kind used maps to a glyph", [...used].every((k) => glyphs[k]), [...used].filter((k) => !glyphs[k]).join(","));
ok("every kind used maps to a place", [...used].every((k) => iconTab[k]), [...used].filter((k) => !iconTab[k]).join(","));
ok("every glyph has a place", kinds.every((k) => iconTab[k]));
ok("rows are drawn through iconSvg() and the old ICON lookup is gone", /iconSvg\(it\.icon\)/.test(browse) && !/\bICON\[/.test(browse) && !/var ICON = /.test(browse));

// 3. Every place has a colour class.
const places = [...new Set(Object.values(iconTab))];
ok("the places are the six tabs plus web", ["history", "library", "inspiration", "memory", "experts", "recipes", "web"].every((p) => places.includes(p)), places.join(","));
const colours = { history: "#F59E0B", library: "#4DA3FF", inspiration: "#A78BFA", memory: "#F472B6", experts: "#2DD4BF", recipes: "#4ADE80", web: "#94A3B8" };
for (const p of places) {
  const m = css.match(new RegExp("\\.bz-t-" + p + "\\s*\\{\\s*--t:\\s*(#[0-9a-fA-F]{6})"));
  ok("browse.css colours the " + p + " icons" + (colours[p] ? " (" + colours[p] + ")" : ""), !!m && (!colours[p] || m[1].toUpperCase() === colours[p]), m ? m[1] : "no .bz-t-" + p);
}
ok("the glyph colour falls back to currentColor where color-mix is missing",
  /--g:\s*currentColor/.test(css) && /@supports\s*\(color:\s*color-mix/.test(css) && /color-mix\(in srgb,\s*var\(--t\)\s*60%,\s*currentColor\)/.test(css));
ok("the old Office-style gradient backgrounds are gone", !/\.bz-ico[^{]*\{[^}]*linear-gradient/.test(css));
ok("the icon box is at least 44px", /\.bz-ico\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s.test(css));

// Rows show the type word, so colour and shape are never the only cue.
ok("a row prints its type word under the title", /bz-result-type">' \+ esc\(it\.type\)/.test(browse));

// 4. The placeholder map covers the six tabs.
const tp = browse.match(/TAB_PLACEHOLDERS\s*=\s*\{([\s\S]*?)\n\s*\};/);
ok("TAB_PLACEHOLDERS covers the six tabs", !!tp && ["history", "library", "inspiration", "memory", "experts", "recipes"].every((t) => new RegExp("\\b" + t + "\\s*:").test(tp[1])));

// 5. The History escape hatch is gone.
ok("historyAll is gone", !/historyAll/.test(browse));
ok("the \"Show everything\" chip is gone", !/Show everything/.test(browse));

// 6. A music result carries its type icon too, and every visit's search starts on All
// (owner, 2026-12-08: "By default, it should search everything").
ok("a music row draws the track icon before its title", /bz-hit-head">' \+ iconSvg\("track"\)/.test(browse));
ok("the music row sets its icon and title side by side", /\.bz-hit-head\s*\{[^}]*display:\s*flex/.test(css));
ok("the result filter starts on All and is not remembered between visits",
  /var filter = "all";/.test(browse) && !/bz\.search\.filter/.test(browse));
ok("closing or clearing the search puts the filter back on All",
  /function closeSearch\(\) \{[^}]*filter = "all";/.test(browse));

// 7. A picture tile carries its type icon too, readable over any photo, and a long result title
// keeps the word searched for in view (owner: "identify what is what ... at a glance").
ok("a picture tile draws the picture icon", /class="bz-hit-img[^"]*"[^\n]*\n[^\n]*iconSvg\("image"\)/.test(browse));
ok("the picture icon sits in the tile's corner on a dark backing",
  /\.bz-hit-img > \.bz-ico\s*\{[^}]*position:\s*absolute/.test(css) && /\.bz-hit-img > \.bz-ico \.bz-ico-frame\s*\{[^}]*fill:\s*#141414/.test(css));
ok("a long result title shows up to four lines before it is cut", /\.bz-result-title\s*\{[^}]*-webkit-line-clamp:\s*4;/.test(css));

console.log(failed === 0 ? "\nALL CHECKS PASSED" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
