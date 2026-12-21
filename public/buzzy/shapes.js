/* Complete the outline on controls with computed borders and keep keyboard focus
   above the fill layer. Resize handles and unboxed role=button rows are untouched. */
(function () {
  'use strict';
  var selector = 'button, a[class*="btn"], a[class*="button"], a[class*="chip"], [data-bz-shaped-button]';
  // Icon hexagons must be REGULAR (owner, 2026-12-08). shapes.css draws a regular one in a square box
  // with no script; in any other box it reads --bz-hex, an exact pixel polygon set here. Keep this
  // list in step with the icon rule in shapes.css (the labelled pills are elongated on purpose).
  var iconSelector = 'button:has(> svg:only-child), button:has(> img:only-child), button[aria-label*="Close"], button[aria-label*="close"], button[aria-label*="Zoom"], button[aria-label*="zoom"], .talk-icon, .bzcm-x, .bzap-x, .bzh-x, #bzGear, .wb-tool, .wb-zoom button, #toolbar .tool, #micBtn.talk-btn, .bz-hex-icon, .bz-totop';
  var SQ3 = Math.sqrt(3);
  function r2(n) { return Math.round(n * 100) / 100; }
  // Regular pointy-top hexagon centred in a w x h box: height H = min(h, w*2/sqrt3), width H*sqrt3/2.
  function hexPoints(w, h, dx, dy) {
    var H = Math.min(h, w * 2 / SQ3), W = H * SQ3 / 2, x0 = (w - W) / 2, y0 = (h - H) / 2;
    dx = dx || 0; dy = dy || 0;
    return [[w/2, y0], [x0+W, y0+H/4], [x0+W, y0+3*H/4], [w/2, y0+H], [x0, y0+3*H/4], [x0, y0+H/4]]
      .map(function (p) { return [r2(p[0] + dx), r2(p[1] + dy)]; });
  }
  function hexPolygon(w, h) {
    return 'polygon(' + hexPoints(w, h).map(function (p) { return p[0] + 'px ' + p[1] + 'px'; }).join(',') + ')';
  }
  var pctHex = /^polygon\(50%\s+0%,\s*93\.3/;
  var hexResize = window.ResizeObserver && new ResizeObserver(function (entries) { fitHexes(entries.map(function (e) { return e.target; })); });
  var hexSeen = new WeakSet(), hexQueue = new Set(), hexFrame = 0;
  function watchHex(el) {
    if (hexSeen.has(el) || !hexResize) return;
    hexSeen.add(el); hexResize.observe(el);   // observe() reports the first size at once
  }
  function watchHexes(root) {
    try {
      if (root.matches(iconSelector)) watchHex(root);
      root.querySelectorAll(iconSelector).forEach(watchHex);
    } catch { /* a browser without :has(): the square fallback in shapes.css still applies */ }
  }
  // Reads first, writes after, so a batch costs one style recalculation, never one per button.
  function fitHexes(els) {
    var plan = els.filter(function (el) { return el.isConnected; }).map(function (el) {
      var clip = getComputedStyle(el).clipPath, w = el.offsetWidth, h = el.offsetHeight;
      var drawn = pctHex.test(clip) || (el.style.getPropertyValue('--bz-hex') !== '' && clip.indexOf('calc(') < 0);
      return {el: el, w: w, h: h, drawn: drawn};
    });
    plan.forEach(function (p) {
      if (p.drawn && p.w > 0 && p.h > 0 && Math.abs(p.w - p.h) > 0.5) {
        p.el.style.setProperty('--bz-hex', hexPolygon(p.w, p.h));
        p.el.style.setProperty('--bz-hex-in', hexPolygon(p.w - 3, p.h - 3));
      } else { p.el.style.removeProperty('--bz-hex'); p.el.style.removeProperty('--bz-hex-in'); }
    });
  }
  function queueHexes(els) {
    els.forEach(function (el) { hexQueue.add(el); });
    if (hexFrame) return;
    hexFrame = requestAnimationFrame(function () {
      hexFrame = 0;
      var batch = Array.from(hexQueue); hexQueue.clear();
      fitHexes(batch);
    });
  }
  function opaqueBackground(el) {
    for (var parent = el.parentElement; parent; parent = parent.parentElement) {
      var color = getComputedStyle(parent).backgroundColor;
      if (color && color !== 'transparent' && !/^rgba\([^)]*,\s*(?:0|0?\.\d+)\s*\)$/.test(color)) return color;
    }
    return getComputedStyle(document.documentElement).colorScheme === 'light' ? '#fff' : '#141414';
  }
  function outline(el) {
    if (!el.isConnected || el.hasAttribute('data-bz-outline')) return;
    // Capture the destination styles, never an in-flight hover/agent transition.
    var oldTransition = el.style.getPropertyValue('transition');
    var oldPriority = el.style.getPropertyPriority('transition');
    el.style.setProperty('transition', 'none', 'important');
    var s = getComputedStyle(el);
    void s.transitionDuration;
    var edge = ['Top','Right','Bottom','Left'].find(function (side) {
      return parseFloat(s['border' + side + 'Width']) > 0 && !/^(none|hidden)$/.test(s['border' + side + 'Style']) && s['border' + side + 'Color'] !== 'rgba(0, 0, 0, 0)';
    });
    if (s.clipPath !== 'none' && edge) {
      el.style.setProperty('--bz-outline-fill', s.backgroundColor);
      el.style.setProperty('--bz-outline-image', s.backgroundImage);
      el.style.setProperty('--bz-outline-underlay', opaqueBackground(el));
      el.style.setProperty('--bz-outline-stroke', s['border' + edge + 'Color']);
      if (s.position === 'static') el.style.setProperty('position', 'relative', 'important');
      el.setAttribute('data-bz-outline', '');
      void getComputedStyle(el).backgroundColor;
    }
    if (oldTransition) el.style.setProperty('transition', oldTransition, oldPriority);
    else el.style.removeProperty('transition');
  }
  // Replaced select elements cannot paint ::before. Draw their inset polygon as
  // a background image, retaining the native control and its existing fill.
  var selects = new WeakMap();
  var selectResize = window.ResizeObserver && new ResizeObserver(function (entries) {
    entries.forEach(function (entry) { outlineSelect(entry.target); });
  });
  function outlineSelect(el) {
    if (!el.isConnected) return;
    var original = selects.get(el);
    if (!original) {
      original = {image:el.style.getPropertyValue('background-image'), priority:el.style.getPropertyPriority('background-image')};
      selects.set(el, original);
      if (selectResize) selectResize.observe(el);
    }
    var oldTransition = el.style.getPropertyValue('transition'), oldPriority = el.style.getPropertyPriority('transition');
    el.style.setProperty('transition', 'none', 'important');
    if (original.image) el.style.setProperty('background-image', original.image, original.priority);
    else el.style.removeProperty('background-image');
    var s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (s.clipPath === 'none' || !r.width || !r.height || parseFloat(s.borderTopWidth) <= 0 || s.borderTopStyle === 'none') {
      if (oldTransition) el.style.setProperty('transition', oldTransition, oldPriority); else el.style.removeProperty('transition');
      return;
    }
    var tip = parseFloat(s.getPropertyValue('--bz-tip')) || 10;
    if (s.getPropertyValue('--bz-tip').trim().endsWith('em')) tip *= parseFloat(s.fontSize);
    var w = r.width, h = r.height, p = 1.5, t = Math.min(w / 2, tip + 1);
    var points = [[t,p],[w-t,p],[w-p,h/2],[w-t,h-p],[t,h-p],[p,h/2]].map(function (point) { return point.join(','); }).join(' ');
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><polygon points="' + points + '" fill="none" stroke="' + s.borderTopColor + '" stroke-width="1.5"/></svg>';
    var image = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
    if (s.backgroundImage !== 'none') image += ', ' + s.backgroundImage;
    el.style.setProperty('background-image', image, 'important');
    void getComputedStyle(el).backgroundImage;
    if (oldTransition) el.style.setProperty('transition', oldTransition, oldPriority); else el.style.removeProperty('transition');
  }
  // Search boxes are hexagons like the buttons (owner, 2026-12-16; the clip is in shapes.css). A text
  // field paints no ::before, so its outline is an SVG background: the polygon sits ON the clip edge
  // at twice the border's width and the clip trims the outer half, which leaves the border's own
  // width all the way round. A focused box gets a 2px line in place of the glow the clip cuts off.
  var fieldSelector = '.bz-search, #fwSearchInput, #aoQ, #rwSearch, [data-bz-shaped-field]';
  var fields = new WeakMap();
  var fieldResize = window.ResizeObserver && new ResizeObserver(function (entries) {
    entries.forEach(function (entry) { outlineField(entry.target); });
  });
  function tipPx(s) {
    var raw = s.getPropertyValue('--bz-tip').trim(), tip = parseFloat(raw) || 10;
    return raw.endsWith('em') ? tip * parseFloat(s.fontSize) : tip;
  }
  function outlineField(el) {
    if (!el.isConnected) return;
    var original = fields.get(el);
    if (!original) {
      original = {image:el.style.getPropertyValue('background-image'), imagePriority:el.style.getPropertyPriority('background-image'),
        origin:el.style.getPropertyValue('background-origin'), originPriority:el.style.getPropertyPriority('background-origin'),
        repeat:el.style.getPropertyValue('background-repeat'), repeatPriority:el.style.getPropertyPriority('background-repeat')};
      fields.set(el, original);
      if (fieldResize) fieldResize.observe(el);
    }
    var oldTransition = el.style.getPropertyValue('transition'), oldPriority = el.style.getPropertyPriority('transition');
    el.style.setProperty('transition', 'none', 'important');
    ['image', 'origin', 'repeat'].forEach(function (k) {
      if (original[k]) el.style.setProperty('background-' + k, original[k], original[k + 'Priority']);
      else el.style.removeProperty('background-' + k);
    });
    var s = getComputedStyle(el), w = el.offsetWidth, h = el.offsetHeight;
    var bw = parseFloat(s.borderTopWidth) || 0;
    if (s.clipPath !== 'none' && w && h && bw > 0 && !/^(none|hidden)$/.test(s.borderTopStyle) && s.borderTopColor !== 'rgba(0, 0, 0, 0)') {
      var line = el.matches(':focus-within') ? Math.max(2, bw) : bw, t = Math.min(w / 2, tipPx(s));
      var points = [[t,0],[w-t,0],[w,h/2],[w-t,h],[t,h],[0,h/2]].map(function (p) { return r2(p[0]) + ',' + r2(p[1]); }).join(' ');
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><polygon points="' + points + '" fill="none" stroke="' + s.borderTopColor + '" stroke-width="' + (2 * line) + '" stroke-linejoin="miter"/></svg>';
      var image = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
      var layers = s.backgroundImage === 'none' ? 0 : s.backgroundImage.split(/,(?![^(]*\))/).length;
      el.style.setProperty('background-image', layers ? image + ', ' + s.backgroundImage : image, 'important');
      // The outline layer is laid from the border edge, like the clip; the page's own layers keep theirs.
      el.style.setProperty('background-origin', layers ? 'border-box, ' + s.backgroundOrigin : 'border-box', 'important');
      el.style.setProperty('background-repeat', layers ? 'no-repeat, ' + s.backgroundRepeat : 'no-repeat', 'important');
      void getComputedStyle(el).backgroundImage;
    }
    if (oldTransition) el.style.setProperty('transition', oldTransition, oldPriority); else el.style.removeProperty('transition');
  }
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches(selector)) outline(root);
    if (root.matches('select')) outlineSelect(root);
    if (root.matches(fieldSelector)) outlineField(root);
    watchHexes(root);
    root.querySelectorAll(selector).forEach(outline);
    root.querySelectorAll('select').forEach(outlineSelect);
    root.querySelectorAll(fieldSelector).forEach(outlineField);
  }
  // Captured outline colours go stale whenever the styles behind them change: re-read ALL of them
  // (scan alone skips controls already marked). A microtask, not a frame: it runs right after the
  // change that queued it (e.g. paint() setting the accent), even in a tab that draws no frames.
  var refreshQueued = false;
  function refresh() {
    refreshQueued = false;
    document.querySelectorAll('[data-bz-outline]').forEach(function (el) { el.removeAttribute('data-bz-outline'); });
    scan(document.documentElement);
  }
  function scheduleRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(refresh);
  }
  window.BeeZillaShapesRefresh = refresh;
  function start() {
    scan(document.documentElement);
    new MutationObserver(function (records) {
      records.forEach(function (record) { record.addedNodes.forEach(scan); });
    }).observe(document.documentElement, {childList:true, subtree:true});
    // The agent's colour (paint() in agents.js) sets data-bz-agent and the accent variables together.
    new MutationObserver(scheduleRefresh).observe(document.documentElement, {attributes:true, attributeFilter:['data-bz-agent']});
    new MutationObserver(function (records) {
      var changed = new Set();
      records.forEach(function (record) { if (record.target.matches(selector + ', select, ' + fieldSelector)) changed.add(record.target); });
      records.forEach(function (r) { try { if (r.target.matches(iconSelector)) watchHex(r.target); } catch { /* no :has() */ } });
      queueHexes(Array.from(new Set(records.map(function (r) { return r.target; }))).filter(function (el) { try { return el.matches(iconSelector); } catch { return false; } }));
      changed.forEach(function (el) {
        if (el.matches('select')) outlineSelect(el);
        else if (el.matches(fieldSelector)) outlineField(el);
        else { el.removeAttribute('data-bz-outline'); outline(el); }
      });
    }).observe(document.documentElement, {attributes:true, subtree:true, attributeFilter:['class','aria-pressed','aria-selected','aria-checked','aria-expanded','disabled']});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once:true}); else start();
  // nav.js adds the sheets asynchronously, so controls marked before a sheet arrived (agents.css,
  // shapes.css) still hold the colours from before it: re-read them all when any sheet loads.
  document.addEventListener('load', function (event) {
    if (event.target.matches && event.target.matches('link[rel="stylesheet"]')) scheduleRefresh();
  }, true);
  window.addEventListener('load', scheduleRefresh);
  // Re-evaluate on interaction so a hover/focus border and fill are preserved.
  ['pointerover','pointerout','focusin','focusout'].forEach(function (type) {
    document.addEventListener(type, function (event) {
      if (!event.target.closest) return;
      // A search box redraws when focus comes or goes anywhere inside it (its buttons included), and
      // when the pointer crosses its own edge, not at every child it passes over.
      var field = event.target.closest(fieldSelector);
      if (field && (type.indexOf('focus') === 0 || !field.contains(event.relatedTarget))) {
        requestAnimationFrame(function () { outlineField(field); });
      }
      var el = event.target.closest('[data-bz-outline], select');
      if (!el) return;
      if (el.matches('select')) { requestAnimationFrame(function () { outlineSelect(el); }); return; }
      el.removeAttribute('data-bz-outline');
      requestAnimationFrame(function () { outline(el); });
    }, true);
  });
  var overlay, frame;
  function clear() { cancelAnimationFrame(frame); if (overlay) overlay.remove(); overlay = null; }
  document.addEventListener('focusin', function (event) {
    clear();
    var el = event.target;
    if (!el.matches(':focus-visible') || !el.matches(selector + ', select, [role="button"]')) return;
    var ns = 'http://www.w3.org/2000/svg';
    overlay = document.createElementNS(ns, 'svg');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483000;overflow:visible';
    var outer = document.createElementNS(ns, 'polygon'), inner = document.createElementNS(ns, 'polygon');
    // Sharp joins: nothing in BeeZilla is rounded, the focus ring included (owner, 2026-12-16).
    [outer, inner].forEach(function (line) { line.setAttribute('fill','none'); line.setAttribute('stroke-linejoin','miter'); overlay.appendChild(line); });
    outer.setAttribute('stroke','#000'); outer.setAttribute('stroke-width','5');
    inner.setAttribute('stroke','#fff'); inner.setAttribute('stroke-width','2');
    document.body.appendChild(overlay);
    function draw() {
      if (!el.isConnected || document.activeElement !== el || !overlay) { clear(); return; }
      var r = el.getBoundingClientRect(), s = getComputedStyle(el), w = r.width, h = r.height, pad = 4;
      overlay.style.left = r.left + 'px'; overlay.style.top = r.top + 'px';
      overlay.setAttribute('width', w); overlay.setAttribute('height', h);
      var points;
      if (s.clipPath === 'none') points = [[pad,pad],[w-pad,pad],[w-pad,h-pad],[pad,h-pad]];
      // The same regular geometry as the clip, inset by pad (square boxes match the percent polygon).
      else if (pctHex.test(s.clipPath) || (el.style.getPropertyValue('--bz-hex') !== '' && s.clipPath.indexOf('calc(') < 0)) points = hexPoints(w - 2*pad, h - 2*pad, pad, pad);
      else {
        var tip = parseFloat(s.getPropertyValue('--bz-tip')) || 10;
        if (s.getPropertyValue('--bz-tip').trim().endsWith('em')) tip *= parseFloat(s.fontSize);
        tip = Math.min(w/2, tip + 3);
        points = [[tip,pad],[w-tip,pad],[w-pad,h/2],[w-tip,h-pad],[tip,h-pad],[pad,h/2]];
      }
      var value = points.map(function (p) { return p.join(','); }).join(' ');
      outer.setAttribute('points',value); inner.setAttribute('points',value);
      frame = requestAnimationFrame(draw);
    }
    draw();
  }, true);
  document.addEventListener('focusout', clear, true);
}());
