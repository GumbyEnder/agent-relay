/*
 * The camera of a video book: one slow, steady zoom over each picture.
 *
 * Owner, 2026-12-16: "Generate one image per 6 to 8 seconds. Pan and zoom out, especially
 * zooming in and out of faces. Only one zoom or pan per image. Never bouncing. Never first
 * zooming out and then zooming back in on the same image."
 *
 * Owner, 2026-12-25: "The key feature is that the audiobook has a video that pans in and out of
 * people's faces." So a push goes all the way to a face and a pull starts on it.
 *
 * Owner, 2026-12-26, after watching one: "when it pans out, sometimes it hits the edge of the screen
 * and then goes sideways instead of continuing to pan out ... it stops before that scene is over, and
 * then it just waits there for the next scene ... It shouldn't go super fast and then slow down and stop
 * ... The timing of the length of the pan out should be the same as the length of the scene."
 *
 * So a move is two frames, one inside the other and both inside the picture: a push goes from the wide
 * one to the close one, a pull from the close one to the wide one. Between them
 *  - all four edges travel in a straight line, so the picture never turns off to a side and never
 *    meets the picture's edge on the way;
 *  - every second brings the picture closer (or further) by the same share, so it never rushes or brakes;
 *  - it lasts as long as the picture is on the screen, through the fade into the next one: it never waits.
 *
 * Shared by the player and the MP4 maker (videobook.js), so what plays on the board is what
 * the file holds, and loaded by scripts/test-video-book.ts to check the rules above.
 */
(function (root) {
  "use strict";

  /** The wide frame of a zoom, as a factor (1 = the whole picture in frame). */
  var WIDE = 1.04;
  /** How much closer (or further) the camera comes every second: on a face, and on anything else. */
  var FACE_SPEED = 0.06, PLACE_SPEED = 0.04;
  /** The closest a picture without a face is taken. */
  var PLACE_CLOSEST = 1.5;
  /** The least change in zoom that still reads as a move, not a nudge. */
  var MIN_ZOOM_CHANGE = 0.08;
  /** Room kept around the focus (a face) so a push never crops the head or chin. */
  var FACE_ROOM = 1.6;
  /** At the closest point of a move on a face, the face (hair to chin) fills this much of the frame's height. */
  var FACE_FILL = 0.5;
  /** Never closer than this, and never so close that a picture is stretched more than SOFTEST at 1080p. */
  var FACE_CLOSEST = 1.9, SOFTEST = 1.3;
  /** The focus keeps its place on the screen while the picture opens or closes around it. Only one that lies
   *  further out than this in the picture is brought in to here in the close frame (0..1 of the frame). */
  var IN_X = [0.28, 0.72], IN_Y = [0.3, 0.6];
  /** A slide (books of others; ours only zoom): its zoom and how far it goes. */
  var PAN_ZOOM = 1.14, PAN_TRAVEL = 0.12;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }

  /** The largest rectangle of the output's shape that fits inside the picture, centred. */
  function coverRect(iw, ih, ow, oh) {
    var r = ow / oh;
    var w = iw, h = iw / r;
    if (h > ih) { h = ih; w = ih * r; }
    return { x: (iw - w) / 2, y: (ih - h) / 2, w: w, h: h };
  }

  /** The focus box (centre x, y and size w, h, all 0..1 of the picture), cleaned. */
  function focusOf(move) {
    var f = (move && move.focus) || {};
    return {
      x: clamp(num(f.x, 0.5), 0, 1),
      y: clamp(num(f.y, 0.4), 0, 1),
      w: clamp(num(f.w, 0.3), 0.02, 1),
      h: clamp(num(f.h, 0.3), 0.02, 1),
    };
  }

  /** The most a frame can zoom while the focus box (with room around it) still fits inside. */
  function maxZoomFor(base, focus, iw, ih) {
    var fw = focus.w * iw * FACE_ROOM, fh = focus.h * ih * FACE_ROOM;
    return Math.max(1, Math.min(base.w / fw, base.h / fh));
  }

  /**
   * How wide the move is at both ends, as zoom factors: { from, to }. A push keeps its close end and starts
   * as wide as the speed allows; a pull keeps its wide end, to reveal. The same in every size of player and
   * in the MP4 (it never looks at the output's size, only at its shape).
   */
  function settle(move, iw, ih, ow, oh) {
    var type = move && (move.type === "pull" || move.type === "pan") ? move.type : "push";
    var base = coverRect(iw, ih, ow, oh), focus = focusOf(move);
    var out = { type: type, focus: focus, dir: move && move.dir === "left" ? "left" : "right" };
    var zmax = maxZoomFor(base, focus, iw, ih);
    if (type === "pan") {
      out.from = out.to = clamp(PAN_ZOOM, 1.06, Math.max(1.06, Math.min(1.3, zmax)));
      return out;
    }
    var seconds = clamp(num(move && move.seconds, 6), 3, 14);
    var least = 1 + MIN_ZOOM_CHANGE, close, ratio, wide = WIDE;
    if (move && move.face === true && move.focus) {
      out.face = true;
      ratio = Math.exp(FACE_SPEED * seconds);
      var sharp = clamp(base.w / 1920 * SOFTEST, 1.2, FACE_CLOSEST);
      close = Math.min(clamp(FACE_FILL * base.h / (focus.h * ih), 1.2, sharp), Math.max(zmax, least));
      // A face that nearly fills the picture: the camera moves as far as the whole face allows, and no further.
      // One that can't be whole in the film's shape (a square picture) still gets a small move, never a still.
      var whole = 0.995 * Math.min(base.h / (focus.h * ih), base.w / (focus.w * iw));
      close = whole >= 1.03 ? Math.min(close, whole) : whole >= 1 ? 1.03 : 1.06;
    } else {
      ratio = Math.exp(PLACE_SPEED * seconds);
      close = clamp(zmax, least, PLACE_CLOSEST);   // still moves when the focus fills the picture; its edge may touch
    }
    wide = Math.max(1, Math.min(wide, close - MIN_ZOOM_CHANGE));
    if (type === "push") {
      if (out.face) wide = Math.max(wide, close / ratio);
      out.from = wide; out.to = Math.max(wide, Math.min(close, wide * ratio));
    } else {
      out.from = Math.max(wide, Math.min(close, wide * ratio)); out.to = wide;
    }
    return out;
  }

  /** The frame of size w×h with the focus at (px, py) of it, kept inside `area`. */
  function frameAt(fx, fy, px, py, w, h, area) {
    return { x: clamp(fx - px * w, area.x, area.x + Math.max(0, area.w - w)), y: clamp(fy - py * h, area.y, area.y + Math.max(0, area.h - h)), w: w, h: h };
  }

  /** The two frames of a zoom: the close one lies inside the wide one, the wide one inside the picture. */
  function frames(m, iw, ih, ow, oh) {
    var base = coverRect(iw, ih, ow, oh), all = { x: 0, y: 0, w: iw, h: ih }, open = Math.min(m.from, m.to), close = Math.max(m.from, m.to);
    var fx = m.focus.x * iw, fy = m.focus.y * ih, w = base.w / close, h = base.h / close;
    var hx = m.focus.w * iw / w / 2 + 0.03, hy = m.focus.h * ih / h / 2 + 0.03;   // room for the whole focus
    var px = clamp(clamp(m.focus.x, IN_X[0], IN_X[1]), Math.min(0.5, hx), Math.max(0.5, 1 - hx));
    var py = clamp(clamp(m.focus.y, IN_Y[0], IN_Y[1]), Math.min(0.5, hy), Math.max(0.5, 1 - hy));
    var wide = frameAt(fx, fy, px, py, base.w / open, base.h / open, all);
    var tight = frameAt(fx, fy, px, py, w, h, wide);
    return m.type === "push" ? { from: wide, to: tight } : { from: tight, to: wide };
  }

  /**
   * Where the camera looks at time t (0..1 of the time the picture is on the screen): the part of the
   * picture to draw into the whole output frame, as { x, y, w, h } in picture pixels.
   */
  function cropAt(move, t, iw, ih, ow, oh) {
    iw = Math.max(1, num(iw, 1)); ih = Math.max(1, num(ih, 1));
    ow = Math.max(1, num(ow, 16)); oh = Math.max(1, num(oh, 9));
    var m = settle(move, iw, ih, ow, oh), k = clamp(num(t, 0), 0, 1);
    if (m.type === "pan") {
      var base = coverRect(iw, ih, ow, oh), w0 = base.w / m.from, h0 = base.h / m.from;
      var travel = Math.min(Math.max(0, iw - w0), PAN_TRAVEL * iw);
      // Centre the slide on the focus where the picture allows it.
      var x0 = clamp(m.focus.x * iw - w0 / 2 - travel / 2, 0, Math.max(0, iw - w0 - travel));
      return { x: x0 + travel * (m.dir === "left" ? 1 - k : k), y: clamp(m.focus.y * ih - h0 / 2, 0, Math.max(0, ih - h0)), w: w0, h: h0 };
    }
    var f = frames(m, iw, ih, ow, oh), grow = f.to.w / f.from.w;
    var w = f.from.w * Math.pow(grow, k);
    // The edges go with the width, so they arrive together: a straight line for each.
    var p = Math.abs(f.to.w - f.from.w) < 1e-9 ? k : (w - f.from.w) / (f.to.w - f.from.w);
    return { x: f.from.x + (f.to.x - f.from.x) * p, y: f.from.y + (f.to.y - f.from.y) * p, w: w, h: w * f.from.h / f.from.w };
  }

  /**
   * The moves for a run of shots, so no picture bounces and the run doesn't repeat itself:
   * a scene opens on its subject and pulls back to reveal (the owner's film rule: "start on the
   * person's face, pull out to reveal"), then the moves alternate; a planned move is kept unless
   * it would repeat the one before (a pan may follow a pan only the other way).
   */
  function planMoves(shots) {
    var out = [];
    var prev = null;
    for (var i = 0; i < shots.length; i++) {
      var s = shots[i] || {};
      var want = s.move && s.move.type;
      var firstOfScene = i === 0 || (shots[i - 1] && shots[i - 1].scene !== s.scene);
      var type;
      if (firstOfScene && !want) type = "pull";
      else if (want === "push" || want === "pull" || want === "pan") type = want;
      else type = prev && prev.type === "push" ? "pull" : "push";
      var dir = s.move && s.move.dir === "left" ? "left" : "right";
      if (prev && type === prev.type) {
        if (type === "pan") dir = prev.dir === "left" ? "right" : "left";
        else type = type === "push" ? "pull" : "push";
      }
      var m = { type: type, focus: (s.move && s.move.focus) || s.focus || null };
      if (type === "pan") m.dir = dir;
      out.push(m);
      prev = m;
    }
    return out;
  }

  /** Does a played shot go one way only (its size and every edge)? For the tests. */
  function isOneWay(move, iw, ih, ow, oh, steps) {
    var n = steps || 48, last = null, ways = {};
    for (var i = 0; i <= n; i++) {
      var c = cropAt(move, i / n, iw, ih, ow, oh);
      if (last) {
        var d = { size: c.w - last.w, left: c.x - last.x, right: c.x + c.w - last.x - last.w, top: c.y - last.y, bottom: c.y + c.h - last.y - last.h };
        for (var key in d) if (Math.abs(d[key]) > 1e-6) {
          var s = d[key] > 0 ? 1 : -1;
          if (ways[key] && s !== ways[key]) return false;
          ways[key] = s;
        }
      }
      last = c;
    }
    return true;
  }

  var api = {
    coverRect: coverRect, settle: settle, cropAt: cropAt, planMoves: planMoves, isOneWay: isOneWay,
    WIDE: WIDE, MIN_ZOOM_CHANGE: MIN_ZOOM_CHANGE, FACE_FILL: FACE_FILL, FACE_CLOSEST: FACE_CLOSEST, FACE_SPEED: FACE_SPEED, PLACE_SPEED: PLACE_SPEED,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.BeeZillaMotion = api;
})(typeof window !== "undefined" ? window : globalThis);
