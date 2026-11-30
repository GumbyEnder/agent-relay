/* Complete the outline on controls with computed borders and keep keyboard focus
   above the fill layer. Resize handles and unboxed role=button rows are untouched. */
(function () {
  'use strict';
  var selector = 'button, a[class*="btn"], a[class*="button"], a[class*="chip"], [data-bz-shaped-button]';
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
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches(selector)) outline(root);
    if (root.matches('select')) outlineSelect(root);
    root.querySelectorAll(selector).forEach(outline);
    root.querySelectorAll('select').forEach(outlineSelect);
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
      records.forEach(function (record) { if (record.target.matches(selector + ', select')) changed.add(record.target); });
      changed.forEach(function (el) { if (el.matches('select')) outlineSelect(el); else { el.removeAttribute('data-bz-outline'); outline(el); } });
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
      var el = event.target.closest && event.target.closest('[data-bz-outline], select');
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
    [outer, inner].forEach(function (line) { line.setAttribute('fill','none'); line.setAttribute('stroke-linejoin','round'); overlay.appendChild(line); });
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
      else if (/^polygon\(50%/.test(s.clipPath)) points = [[w/2,pad],[w-pad,h*.25+pad/2],[w-pad,h*.75-pad/2],[w/2,h-pad],[pad,h*.75-pad/2],[pad,h*.25+pad/2]];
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
