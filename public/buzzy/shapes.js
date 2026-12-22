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
  // Search boxes and text boxes are hexagons like the buttons (owner, 2026-12-16: "make it so that the
  // search box is the same shape as one of those buttons"; 2026-12-21: "This should be the same for text
  // boxes"). The clip is in shapes.css. .bz-search and .talk-field are boxes round a bare field, so the
  // box has the shape. Every other text field that draws a box of its own is marked here
  // (data-bz-shaped-field), so a new page needs no list kept for it; data-bz-native opts one out.
  // A text field paints no ::before, so its outline is an SVG background: the polygon sits ON the clip
  // edge at twice the border's width and the clip trims the outer half, which leaves the border's own
  // width all the way round. A focused box gets a 2px accent line in place of the ring the clip cuts off.
  // The Talk bar round the button and the box is painted whole, not clipped: its privacy window opens
  // out of it, and a clip would cut that off.
  var wrapSelector = '.bz-search, .talk-field';
  var paintSelector = '.talk-bar';
  var fieldSelector = wrapSelector + ', ' + paintSelector + ', [data-bz-shaped-field]';
  var textSelector = 'textarea, input:not([type]), ' + ['text', 'search', 'email', 'password', 'url', 'tel', 'number',
    'date', 'time', 'datetime-local', 'month', 'week'].map(function (t) { return 'input[type="' + t + '"]'; }).join(', ');
  var highContrast = window.matchMedia ? window.matchMedia('(forced-colors: active)') : {matches:false};
  // What this script wrote on a box, and what the page had there. Taken back before each look, unless
  // the page has written over it since: then that is the page's own, and stays.
  var wrote = new WeakMap();
  function put(el, prop, value) {
    var rec = wrote.get(el) || {}, was = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
    el.style.setProperty(prop, value, 'important');
    rec[prop] = {was:was, ours:el.style.getPropertyValue(prop)};
    wrote.set(el, rec);
  }
  function takeBack(el) {
    var rec = wrote.get(el);
    if (!rec) return;
    Object.keys(rec).forEach(function (prop) {
      if (el.style.getPropertyValue(prop) !== rec[prop].ours) return;
      if (rec[prop].was[0]) el.style.setProperty(prop, rec[prop].was[0], rec[prop].was[1]);
      else el.style.removeProperty(prop);
    });
    wrote.delete(el);
  }
  var fieldResize = window.ResizeObserver && new ResizeObserver(function (entries) {
    shapeFields(entries.map(function (entry) { return entry.target; }));
  });
  function tipPx(s) {
    var raw = s.getPropertyValue('--bz-tip').trim(), tip = parseFloat(raw) || 10;
    if (/rem$/.test(raw)) return tip * parseFloat(getComputedStyle(document.documentElement).fontSize);
    return /em$/.test(raw) ? tip * parseFloat(s.fontSize) : tip;
  }
  function seen(color) { return !!color && color !== 'transparent' && !/^rgba\([^)]*,\s*0\s*\)$/.test(color); }
  function edge(s, side) { return parseFloat(s['border' + side + 'Width']) > 0 && !/^(none|hidden)$/.test(s['border' + side + 'Style']) && seen(s['border' + side + 'Color']); }
  // The box's true size, edge to edge, in fractions of a pixel: offsetHeight rounds, and an outline drawn
  // half a pixel too tall loses its bottom line under the clip. (Not the rect on screen: the board zooms.)
  function boxSize(s) {
    var whole = s.boxSizing === 'border-box';
    function side(size, a, b) {
      return parseFloat(s[size]) + (whole ? 0 : [a, b].reduce(function (n, k) { return n + parseFloat(s['padding' + k]) + parseFloat(s['border' + k + 'Width']); }, 0));
    }
    return [side('width', 'Left', 'Right') || 0, side('height', 'Top', 'Bottom') || 0];
  }
  // A box of its own: a line above and below, or a fill unlike what it sits on. An underline is not a box.
  function drawsBox(el, s) {
    return (edge(s, 'Top') && edge(s, 'Bottom')) || (seen(s.backgroundColor) && s.backgroundColor !== opaqueBackground(el));
  }
  // Every write, then every read, then every write, so a page of boxes costs a few style passes, not a few each.
  function shapeFields(list) {
    var jobs = Array.from(new Set(list)).filter(function (el) { return el.isConnected; }).map(function (el) {
      var job = {el:el, text:el.matches(textSelector), paint:el.matches(paintSelector), transition:[el.style.getPropertyValue('transition'), el.style.getPropertyPriority('transition')]};
      // Read the page's own styles, never ours, and never a hover or focus colour in mid-change.
      el.style.setProperty('transition', 'none', 'important');
      el.removeAttribute('data-bz-lined');
      takeBack(el);
      return job;
    });
    jobs.forEach(function (job) {
      var el = job.el, s = getComputedStyle(el), size = el.offsetWidth ? boxSize(s) : [0, 0], w = r2(size[0]), h = r2(size[1]);
      job.shaped = job.text
        ? !el.hasAttribute('data-bz-native') && !(el.parentElement && el.parentElement.closest(wrapSelector)) && drawsBox(el, s)
        : job.paint || s.clipPath !== 'none';
      if (!job.shaped || !w || !h || highContrast.matches) return;
      // As deep as the buttons' points for its height, up to the Talk button's 14px on a tall box.
      var tip = job.tip = Math.min(w / 6, job.text ? Math.max(6, Math.min(14, Math.round(h * .24))) : tipPx(s));
      if (el.tagName === 'INPUT') {
        // One line of words sits level with the points, so it only needs to clear the slant at its own height.
        var tall = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.2, clear = tip * Math.min(1, tall / h) + 3;
        job.pad = ['Left', 'Right'].map(function (side) { return parseFloat(s['padding' + side]) + parseFloat(s['border' + side + 'Width']) < clear ? r2(clear) : 0; });
      }
      var bw = edge(s, 'Top') ? parseFloat(s.borderTopWidth) : 0, focused = !job.paint && el.matches(':focus-within');
      if (!focused && !bw) return;
      var accent = s.getPropertyValue('--bz-accent').trim();
      var color = focused && accent && el.getAttribute('aria-invalid') !== 'true' ? accent : s.borderTopColor;
      var line = focused ? Math.max(2, bw) : bw, i = job.paint ? line / 2 : 0;   // painted: the whole line inside the box
      var points = [[tip,i],[w-tip,i],[w-i,h/2],[w-tip,h-i],[tip,h-i],[i,h/2]].map(function (p) { return r2(p[0]) + ',' + r2(p[1]); }).join(' ');
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><polygon points="' + points + '" fill="' + (job.paint ? s.getPropertyValue('--bz-fill').trim() || opaqueBackground(el) : 'none') +
        '" stroke="' + color + '" stroke-width="' + (job.paint ? line : 2 * line) + '" stroke-linejoin="miter"/></svg>';
      job.color = color;
      if (job.paint) { job.layer = ['url("data:image/svg+xml,' + encodeURIComponent(svg) + '")', 'border-box', 'no-repeat']; return; }
      var image = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")', own = s.backgroundImage !== 'none';
      // The outline layer is laid from the border edge, like the clip; the page's own layers keep theirs.
      job.layer = [own ? image + ', ' + s.backgroundImage : image, own ? 'border-box, ' + s.backgroundOrigin : 'border-box', own ? 'no-repeat, ' + s.backgroundRepeat : 'no-repeat'];
    });
    jobs.forEach(function (job) {
      var el = job.el;
      if (job.text) {
        el.toggleAttribute('data-bz-shaped-field', job.shaped);
        if (job.shaped && job.tip) el.style.setProperty('--bz-tip', r2(job.tip) + 'px'); else if (!job.shaped) el.style.removeProperty('--bz-tip');
      }
      if (job.layer) {
        ['background-image', 'background-origin', 'background-repeat'].forEach(function (k, i) { put(el, k, job.layer[i]); });
        // The drawn line replaces the border (shapes.css), which would lie over its outer pixel.
        el.style.setProperty('--bz-line', job.color);
        el.setAttribute('data-bz-lined', '');
        if (job.paint) { put(el, 'background-color', 'transparent'); put(el, 'box-shadow', 'none'); }
      }
      if (job.pad) ['padding-left', 'padding-right'].forEach(function (k, i) { if (job.pad[i]) put(el, k, job.pad[i] + 'px'); });
      if (job.shaped && fieldResize) fieldResize.observe(el, {box:'border-box'});
    });
    if (jobs.length) void getComputedStyle(jobs[jobs.length - 1].el).backgroundImage;
    jobs.forEach(function (job) {
      if (job.transition[0]) job.el.style.setProperty('transition', job.transition[0], job.transition[1]);
      else job.el.style.removeProperty('transition');
    });
  }
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches(selector)) outline(root);
    if (root.matches('select')) outlineSelect(root);
    watchHexes(root);
    root.querySelectorAll(selector).forEach(outline);
    root.querySelectorAll('select').forEach(outlineSelect);
    var boxes = Array.from(root.querySelectorAll(fieldSelector + ', ' + textSelector));
    if (root.matches(fieldSelector + ', ' + textSelector)) boxes.push(root);
    if (boxes.length) shapeFields(boxes);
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
      var changed = new Set(), boxes = [];
      records.forEach(function (record) { if (record.target.matches(selector + ', select, ' + fieldSelector + ', ' + textSelector)) changed.add(record.target); });
      records.forEach(function (r) { try { if (r.target.matches(iconSelector)) watchHex(r.target); } catch { /* no :has() */ } });
      queueHexes(Array.from(new Set(records.map(function (r) { return r.target; }))).filter(function (el) { try { return el.matches(iconSelector); } catch { return false; } }));
      changed.forEach(function (el) {
        if (el.matches('select')) outlineSelect(el);
        else if (el.matches(fieldSelector + ', ' + textSelector)) boxes.push(el);
        else { el.removeAttribute('data-bz-outline'); outline(el); }
      });
      if (boxes.length) shapeFields(boxes);
    }).observe(document.documentElement, {attributes:true, subtree:true, attributeFilter:['class','aria-pressed','aria-selected','aria-checked','aria-expanded','disabled','aria-invalid']});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once:true}); else start();
  // nav.js adds the sheets asynchronously, so controls marked before a sheet arrived (agents.css,
  // shapes.css) still hold the colours from before it: re-read them all when any sheet loads.
  document.addEventListener('load', function (event) {
    if (event.target.matches && event.target.matches('link[rel="stylesheet"]')) scheduleRefresh();
  }, true);
  window.addEventListener('load', scheduleRefresh);
  if (highContrast.addEventListener) highContrast.addEventListener('change', scheduleRefresh);
  // Re-evaluate on interaction so a hover/focus border and fill are preserved.
  ['pointerover','pointerout','focusin','focusout'].forEach(function (type) {
    document.addEventListener(type, function (event) {
      if (!event.target.closest) return;
      // A box redraws when focus comes or goes anywhere inside it (its buttons included), and when
      // the pointer crosses its own edge, not at every child it passes over. So does a bare field with
      // no box round it: a title you click to rename may draw its box only while you type.
      var boxes = [], box = event.target.closest(fieldSelector) || event.target.closest(textSelector);
      for (; box; box = box.parentElement && box.parentElement.closest(fieldSelector)) {
        if (type.indexOf('focus') === 0 || !box.contains(event.relatedTarget)) boxes.push(box);
      }
      if (boxes.length) requestAnimationFrame(function () { shapeFields(boxes); });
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
