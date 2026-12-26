/*
 * The camera of a video book: one slow, smooth move over each picture.
 *
 * Owner, 2026-12-16: "Generate one image per 6 to 8 seconds. Pan and zoom out, especially
 * zooming in and out of faces. Only one zoom or pan per image. Never bouncing. Never first
 * zooming out and then zooming back in on the same image."
 *
 * So a shot's move is ONE of: push (zoom in toward the focus, usually a face), pull (start
 * close on the focus and pull back to reveal), or pan (slide across at a steady zoom). The
 * easing is smootherstep (6t^5 - 15t^4 + 10t^3), which only ever goes forward: the zoom and
 * the position change in one direction for the whole shot, so a picture can never bounce.
 * The face stays in frame: a push stops before the crop would cut the head or chin.
 *
 * Owner, 2026-12-25: "The key feature is that the audiobook has a video that pans in and out of
 * people's faces." So when a face was found in the picture (move.face), a push goes all the way
 * to it and a pull starts on it: at its closest the face fills about half the frame's height,
 * never past what keeps the picture sharp, and never faster than FACE_SPEED.
 *
 * Shared by the player and the MP4 maker (videobook.js), so what plays on the board is what
 * the file holds, and loaded by scripts/test-video-book.ts to check the rules above.
 */
(function (root) {
  "use strict";

  /** How far the camera moves, as zoom factors (1 = the whole picture in frame). */
  var PUSH_FROM = 1.04, PUSH_TO = 1.2;
  var PULL_FROM = 1.2, PULL_TO = 1.05;
  var PAN_ZOOM = 1.14, PAN_TRAVEL = 0.12;
  /** The least change in zoom that still reads as a move, not a nudge. */
  var MIN_ZOOM_CHANGE = 0.08;
  /** Room kept around the focus (a face) so a push never crops the head or chin. */
  var FACE_ROOM = 1.6;
  /** The move finishes this far through the shot; the camera then rests (the owner's video guide). */
  var MOVE_SHARE = 0.7;
  /** At the closest point of a move on a face, the face (hair to chin) fills this much of the frame's height. */
  var FACE_FILL = 0.5;
  /** Never closer than this, and never so close that a picture is stretched more than SOFTEST at 1080p. */
  var FACE_CLOSEST = 1.9, SOFTEST = 1.3;
  /** How much closer (or further) the camera may come per second of its move: 9 % reads as a move, not a rush. */
  var FACE_SPEED = 0.09;
  /** Where a face sits at the closest point: a little above the middle, as a portrait is framed. */
  var FACE_ABOVE = 0.07;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }

  /** 0 → 1 with a gentle start and end; never goes back. */
  function ease(t) {
    t = clamp(num(t, 0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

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

  /** The most a crop can zoom while the focus box (with room around it) still fits inside. */
  function maxZoomFor(base, focus, iw, ih) {
    var fw = focus.w * iw * FACE_ROOM, fh = focus.h * ih * FACE_ROOM;
    return Math.max(1, Math.min(base.w / fw, base.h / fh));
  }

  /**
   * A move on a face: how close it comes and where it starts, from the face's own size. The change is
   * the same in every size of player and in the MP4 (it never looks at the output's size). A push keeps
   * its close end and starts as wide as the speed allows; a pull keeps its wide end, to reveal.
   */
  function faceZooms(type, base, focus, iw, ih, seconds, zmax) {
    var sharp = clamp(base.w / 1920 * SOFTEST, PUSH_TO, FACE_CLOSEST);
    var close = Math.min(clamp(FACE_FILL * base.h / (focus.h * ih), PUSH_TO, sharp), Math.max(zmax, 1 + MIN_ZOOM_CHANGE));
    // A face that nearly fills the picture: the camera moves as far as the whole face allows, and no further.
    close = Math.min(close, Math.max(1, 0.995 * Math.min(base.h / (focus.h * ih), base.w / (focus.w * iw))));
    var ratio = Math.exp(FACE_SPEED * MOVE_SHARE * clamp(num(seconds, 6), 3, 12));
    // At its wide end the camera looks at the middle of the picture: wide enough that a face near the edge is whole.
    var aside = Math.abs(focus.x * iw - (base.x + base.w / 2)) + focus.w * iw / 2, over = Math.abs(focus.y * ih - (base.y + base.h / 2)) + focus.h * ih / 2;
    var whole = Math.max(1, Math.min(base.w / (2 * aside), base.h / (2 * over)));
    if (type === "push") {
      var start = Math.max(1, Math.min(close / ratio, whole));
      return { from: start, to: Math.min(close, start * ratio) };
    }
    var wide = Math.min(PULL_TO, close - MIN_ZOOM_CHANGE, whole);
    return { from: Math.min(close, Math.max(1, wide) * ratio), to: Math.max(1, wide) };
  }

  /**
   * The move as it will really play: the zooms adjusted so the focus stays in frame and the
   * change is still big enough to see. Always one direction: push grows, pull shrinks, pan holds.
   */
  function settle(move, iw, ih, ow, oh) {
    var type = move && (move.type === "pull" || move.type === "pan") ? move.type : "push";
    var base = coverRect(iw, ih, ow, oh);
    var focus = focusOf(move);
    var zmax = maxZoomFor(base, focus, iw, ih);
    var out = { type: type, focus: focus, dir: move && move.dir === "left" ? "left" : "right" };
    if (type === "pan") {
      out.from = out.to = clamp(num(move && move.zoom, PAN_ZOOM), 1.06, Math.max(1.06, Math.min(1.3, zmax)));
      return out;
    }
    if (move && move.face === true && move.focus) {
      var z = faceZooms(type, base, focus, iw, ih, move.seconds, zmax);
      out.face = true; out.from = z.from; out.to = z.to;
      return out;
    }
    var big = clamp(num(move && (type === "push" ? move.to : move.from), type === "push" ? PUSH_TO : PULL_FROM), 1.02, 1.6);
    var small = clamp(num(move && (type === "push" ? move.from : move.to), type === "push" ? PUSH_FROM : PULL_TO), 1, 1.5);
    big = Math.min(big, zmax);
    if (big - small < MIN_ZOOM_CHANGE) {
      // A face that fills the picture leaves little room: start wider instead of zooming less.
      small = Math.max(1, big - MIN_ZOOM_CHANGE);
      if (big - small < MIN_ZOOM_CHANGE) big = small + MIN_ZOOM_CHANGE;   // still moves; the face edge may touch
    }
    if (type === "push") { out.from = small; out.to = big; }
    else { out.from = big; out.to = small; }
    return out;
  }

  /** Keep a crop of size w×h centred near (cx, cy) inside the picture. */
  function place(cx, cy, w, h, iw, ih) {
    var x = clamp(cx - w / 2, 0, Math.max(0, iw - w));
    var y = clamp(cy - h / 2, 0, Math.max(0, ih - h));
    return { x: x, y: y, w: w, h: h };
  }

  /**
   * Where the camera looks at time t (0..1 through the shot): the part of the picture to draw
   * into the whole output frame, as { x, y, w, h } in picture pixels.
   */
  function cropAt(move, t, iw, ih, ow, oh) {
    iw = Math.max(1, num(iw, 1)); ih = Math.max(1, num(ih, 1));
    ow = Math.max(1, num(ow, 16)); oh = Math.max(1, num(oh, 9));
    var m = settle(move, iw, ih, ow, oh);
    var k = ease(num(t, 0) / MOVE_SHARE);
    var base = coverRect(iw, ih, ow, oh);
    var fx = m.focus.x * iw, fy = m.focus.y * ih;
    if (m.face) {
      // The face a little above the middle when it is closest, as far as its chin and hair leave room.
      var tight = base.h / Math.max(m.from, m.to);
      fy += Math.min(FACE_ABOVE * tight, Math.max(0, (tight - m.focus.h * ih) / 2));
    }
    var bx = base.x + base.w / 2, by = base.y + base.h / 2;
    if (m.type === "pan") {
      var w0 = base.w / m.from, h0 = base.h / m.from;
      var room = Math.max(0, iw - w0);
      var travel = Math.min(room, PAN_TRAVEL * iw);
      // Centre the slide on the focus where the picture allows it.
      var mid = clamp(fx, w0 / 2 + travel / 2, iw - w0 / 2 - travel / 2);
      var startX = m.dir === "left" ? mid + travel / 2 : mid - travel / 2;
      var endX = m.dir === "left" ? mid - travel / 2 : mid + travel / 2;
      var cy = clamp(fy, h0 / 2, ih - h0 / 2);
      return place(startX + (endX - startX) * k, cy, w0, h0, iw, ih);
    }
    var z = m.from + (m.to - m.from) * k;
    // On a face the frame's edges travel in a straight line, so a face that is whole at both ends is whole all the way.
    if (m.face) z = 1 / (1 / m.from + (1 / m.to - 1 / m.from) * k);
    var w = base.w / z, h = base.h / z;
    // A push travels from the middle toward the focus; a pull starts on the focus and opens out.
    var ax = m.type === "push" ? bx : fx, ay = m.type === "push" ? by : fy;
    var zx = m.type === "push" ? fx : bx, zy = m.type === "push" ? fy : by;
    // The centre follows the zoom's own progress, so it arrives exactly when the zoom does.
    var p = m.face || m.to === m.from ? k : (z - m.from) / (m.to - m.from);
    return place(ax + (zx - ax) * p, ay + (zy - ay) * p, w, h, iw, ih);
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

  /** Is the zoom in a played shot monotonic (one direction only)? For the tests. */
  function isOneWay(move, iw, ih, ow, oh, steps) {
    var n = steps || 48, last = null, dir = 0;
    for (var i = 0; i <= n; i++) {
      var c = cropAt(move, i / n, iw, ih, ow, oh);
      if (last) {
        var d = c.w - last.w;
        if (Math.abs(d) > 1e-6) {
          var s = d > 0 ? 1 : -1;
          if (dir && s !== dir) return false;
          dir = s;
        }
      }
      last = c;
    }
    return true;
  }

  var api = {
    ease: ease, coverRect: coverRect, settle: settle, cropAt: cropAt, planMoves: planMoves, isOneWay: isOneWay,
    PUSH_FROM: PUSH_FROM, PUSH_TO: PUSH_TO, PULL_FROM: PULL_FROM, PULL_TO: PULL_TO, MIN_ZOOM_CHANGE: MIN_ZOOM_CHANGE,
    FACE_FILL: FACE_FILL, FACE_CLOSEST: FACE_CLOSEST, FACE_SPEED: FACE_SPEED, MOVE_SHARE: MOVE_SHARE,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.BeeZillaMotion = api;
})(typeof window !== "undefined" ? window : globalThis);
