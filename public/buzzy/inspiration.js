/*
 * Inspiration, under the Talk box: always the same three panels, in the same order.
 *
 *   From your team · From your history · From the greater community
 *
 * Owner, 23 December 2026: "On the inspiration list, rather than opportunities for you, it should say from your
 * team, from your history, from the greater community. 2 rows for each, with the greater community just going
 * infinitely long. … And the music, all pictures, whatever filters, documents filters, those have got to be at the
 * top no matter what. So you can say all or music across all those panels. And if there isn't like 2 rows of panels
 * for music, it should automatically just trim that panel down to 1 … The whole way it's laid out isn't spaced
 * properly and structured properly for understanding."
 *
 *   var page = BeeZillaInspiration.mount(el, { onPrompt: function (text) { ... } });
 *   page.refresh();        // read everything again; returns a Promise
 *   page.filter('audio');  // photo, video, audio, 3d, document or book, in all three panels; null shows everything
 *   page.destroy();        // remove everything this mount added to the page
 *   page.panels            // team, history, community: open-boards.js puts the shared boards in them
 *
 * A panel is a name and full rows of cards of one size. While folded it shows two rows, or one when two can't be
 * filled, and "Show all" unfolds it; the community's never folds and goes on as you scroll. Every card is a picture
 * (or what stands for one), a name and one line, so nothing needs working out.
 *
 * This file fills From your history with the person's own finished work, and From your team with the documents of
 * the teams they are in. It reads:
 *   GET /api/buzzy/assets?order=newest&limit=200[&offset=][&kind=]   -> { ok, files: <a count>, items: [...] }
 *   GET /api/buzzy/documents?owner=self                              -> { documents: [...] }
 *   GET /api/buzzy/video-books                                       -> { books: [...] }
 *   GET /api/buzzy/team/account                                      -> { accounts: [mine, then each team's] }
 * Plain ES5, no build step, no libraries. Everything from a person or the server goes in through textContent.
 */
(function (global) {
  'use strict';

  var PAGE = 200;
  var ASSETS_URL = '/api/buzzy/assets?order=newest&limit=' + PAGE;
  var DOCUMENTS_URL = '/api/buzzy/documents?owner=';
  var BOOKS_URL = '/api/buzzy/video-books';
  var TEAMS_URL = '/api/buzzy/team/account';
  var ASSET_FILE_PREFIX = '/api/buzzy/assets/';
  var LIBRARY_PATH = '/buzzy/library?job=';
  var BOOK_PATH = '/buzzy/video-book?id=';
  var FOCUSABLE = 'a[href], button:not([disabled]), audio[controls], .insp-playing video, input:not([disabled]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  var ROWS = 2;        // of a folded panel
  var MORE_ROWS = 4;   // at a time, as an unfolded one is scrolled
  var DRY = 5;         // pages in a row with nothing to show: stop reading on, and offer a button

  // What there is to ask for while nothing is finished yet.
  var IDEAS = [
    ['Design a logo for my bakery', 'photo'],
    ["Make a song for my shop's opening", 'audio'],
    ['Make a 3D model of my product', '3d'],
    ['Write a price list for my services', 'document'],
    ['Draft a welcome email for new customers', 'document'],
    ['Plan a launch week', 'document']
  ];

  var KINDS = {
    photo: { name: 'Picture', many: 'pictures', icon: 'kind-image' },
    video: { name: 'Video', many: 'videos', icon: 'kind-video' },
    audio: { name: 'Song', many: 'music', icon: 'kind-audio' },
    '3d': { name: '3D model', many: '3D models', icon: 'kind-model' },
    file: { name: 'File', many: 'files', icon: 'kind-file' },
    document: { name: 'Document', many: 'documents', icon: 'kind-doc' },
    book: { name: 'Video book', many: 'books', icon: 'kind-book' },
    idea: { name: 'Idea', many: 'ideas', icon: 'bulb' },
    board: { name: 'Board', many: 'boards', icon: 'board' }
  };

  var IMAGE_EXT = { png: true, jpg: true, jpeg: true, gif: true, webp: true, avif: true, bmp: true, svg: true };
  var AUDIO_EXT = { mp3: true, wav: true, m4a: true, aac: true, ogg: true, oga: true, flac: true };
  var MODEL_EXT = { glb: true, gltf: true, obj: true, usdz: true };
  var VIDEO_EXT = { mp4: true, m4v: true, mov: true, webm: true };

  var uid = 0;

  /* ---------- small helpers ---------- */

  function h(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function decorative(node) {
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function str(v) {
    return v == null ? '' : String(v);
  }

  function capital(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function inMap(map, key) {
    return key !== '' && Object.prototype.hasOwnProperty.call(map, key);
  }

  // One of the icons every page has (icons.css): decoration, never the only thing that says what something is.
  function icon(name, cls) {
    var i = h('span', 'bz-i' + (cls ? ' ' + cls : ''));
    i.setAttribute('data-bz-ico', name);
    return decorative(i);
  }

  function button(label, iconName, cls) {
    var b = h('button', cls || '', label);
    b.type = 'button';
    if (iconName) b.setAttribute('data-bz-icon', iconName);
    return b;
  }

  // A button that is only its icon (buttons.css draws it as a small hexagon).
  function iconButton(cls, label, iconName) {
    var b = button('', iconName, cls);
    b.title = label;
    b.setAttribute('aria-label', label);
    return b;
  }

  function makeAudio(url, cls, title) {
    // Music always shows its sound (owner, 2026-11-18): the shared waveform player
    // when it is on the page, the browser's own player otherwise.
    if (global.BeeZillaWave && global.BeeZillaWave.player) {
      var wave = global.BeeZillaWave.player(url, { title: title });
      wave.className += ' ' + cls;
      return wave;
    }
    var audio = document.createElement('audio');
    audio.className = cls;
    audio.setAttribute('data-bz-player', '');
    audio.setAttribute('data-bz-wave', '');
    audio.preload = 'none';
    audio.src = url;
    return audio;
  }

  function mainLink(url, label, download) {
    var a = document.createElement('a');
    a.className = 'insp-btn-link';
    a.href = url;
    if (download) a.setAttribute('download', download);
    a.textContent = label;
    return a;
  }

  function elementOf(node) {
    var n = node;
    while (n && n.nodeType !== 1) n = n.parentNode;
    return n || null;
  }

  /* ---------- a card, and what it is seen by ---------- */

  // Every card on this page: o = { key, kind, icon, title, by, sub, more, label }. Its line is `sub`, with `by`
  // before it ("Shared by", then the name) and `more` after it ("Song · 22 Dec") where there is room.
  // Returns { el, face }.
  function card(o) {
    var el = h('article', 'insp-card bz-cut-box insp-card--' + o.kind);
    var face = h('div', 'insp-face');
    var name = h('p', 'insp-name', o.title);
    el.tabIndex = 0;
    el.setAttribute('data-kind', o.kind);
    el.setAttribute('data-key', o.key);
    el.setAttribute('aria-label', o.label || (o.name || KINDS[o.kind].name) + ': ' + o.title);
    el.appendChild(face);
    el.appendChild(name);
    if (o.sub) {
      var sub = h('p', 'insp-sub');
      sub.appendChild(icon(o.icon || KINDS[o.kind].icon));
      var said = h('span', '', o.sub);
      if (o.by) said.insertBefore(h('span', 'insp-sub-wide', o.by + ' '), said.firstChild);
      if (o.more) said.appendChild(h('span', 'insp-sub-wide', ' · ' + o.more));
      sub.appendChild(said);
      el.appendChild(sub);
    }
    return { el: el, face: face };
  }

  function showSign(face, name) {
    face.textContent = '';
    face.appendChild(icon(name, 'insp-sign'));
  }

  // A picture over the whole face; when it is gone, whatever `instead` draws.
  function showPicture(face, url, alt, instead) {
    var img = document.createElement('img');
    img.className = 'insp-img';
    img.alt = alt || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('error', function () {
      if (img.parentNode) img.parentNode.removeChild(img);
      instead();
    });
    img.src = url;
    face.insertBefore(img, face.firstChild);
  }

  // The first words of a document, like the top of its page.
  function showWords(face, text) {
    var words = plainWords(text).slice(0, 320);
    face.textContent = '';
    face.classList.add('insp-face--words');
    face.appendChild(icon('kind-doc', 'insp-sign'));   // on a phone, beside the corner's button
    face.appendChild(decorative(h('p', 'insp-words', words)));
  }

  // An Idea Board without a picture, in small: what its cards are called.
  function showNotes(face, titles) {
    var box = decorative(h('div', 'insp-notes'));
    titles.slice(0, 4).forEach(function (title) {
      box.appendChild(h('span', 'bz-cut-box', title.length > 34 ? title.slice(0, 34).replace(/\s+\S*$/, '') + '…' : title));
    });
    face.textContent = '';
    face.appendChild(box);
  }

  // A song at the foot of the face, with its waveform.
  function showSong(face, url, title) {
    face.classList.add('insp-face--song');
    face.appendChild(makeAudio(url, 'insp-audio', title));
  }

  // The marks of the text format documents are kept in say nothing on a card.
  function plainWords(text) {
    return str(text).slice(0, 4000)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
      .replace(/^[\s|:=-]+$/gm, ' ')
      .replace(/[*`~]+/g, '')
      .replace(/(^|[\s(])_+|_+(?=[\s.,;:!?)]|$)/g, '$1')
      .replace(/\|+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* ---------- a panel ---------- */

  // o = { id, title, from: [names of what fills it], endless, none: function (kind) -> words or an element,
  //       start: { note, items } for a panel with nothing in it at all }.
  // An item is { key, sig, kinds: [...], ts, lead, make: function () -> its card }.
  function makePanel(o) {
    uid += 1;
    var el = h('section', 'insp-panel');
    var title = h('h2', 'insp-panel-title', o.title);
    var fold = button('', '', 'insp-fold');
    var line = h('p', 'insp-panel-note');
    var grid = h('div', 'insp-grid');
    var none = h('div', 'insp-none');
    var foot = h('div', 'insp-foot');
    var more = button('Show more', 'down', 'insp-more');
    var up = button('Show less', 'shrink', 'insp-less');
    title.id = 'insp-panel-' + uid;
    el.setAttribute('data-panel', o.id);
    el.setAttribute('aria-labelledby', title.id);
    [title, fold, line, grid, none, foot].forEach(function (n) { el.appendChild(n); });
    foot.appendChild(more);
    foot.appendChild(up);
    fold.hidden = line.hidden = none.hidden = more.hidden = up.hidden = true;

    var sources = {};              // name -> { items, has: function (kind), more: function (kind) }
    var waiting = o.from.slice();  // who has not answered yet
    var cards = {};                // key -> { sig, node }, so what is playing plays on
    var kind = null, open = !!o.endless, rows = MORE_ROWS, dry = 0, busy = false, dead = false, words = '';
    var seen = null, sizes = null, was = 0;

    function columns() {
      var t = '';
      try { t = str(global.getComputedStyle(grid).gridTemplateColumns); } catch (err) { t = ''; }
      return /^[\d.]+px(\s+[\d.]+px)*$/.test(t) ? t.split(/\s+/).length : 4;
    }

    function everything() {
      var list = [];
      o.from.forEach(function (name) { if (sources[name]) list = list.concat(sources[name].items); });
      return list;
    }

    function matching() {
      var all = everything();
      if (!all.length && !waiting.length && o.start) all = o.start.items;
      return all.filter(function (it) { return !kind || it.kinds.indexOf(kind) >= 0; })
        .sort(function (a, b) { return (b.lead ? 1 : 0) - (a.lead ? 1 : 0) || b.ts - a.ts; });
    }

    function unread() {
      return o.from.filter(function (name) { var s = sources[name]; return !!(s && s.has && s.has(kind)); });
    }

    function readOn() {
      var names = unread();
      if (busy || dead || !names.length) return;
      var had = matching().length;
      busy = true;
      Promise.all(names.map(function (name) { return sources[name].more(kind); })).then(function () {
        dry = matching().length > had ? 0 : dry + 1;
      }, function () {
        dry = DRY;
      }).then(function () {
        busy = false;
        draw();
      });
    }

    // Asked for by scrolling to the end of an unfolded panel.
    function further() {
      if (dead || !open) return;
      if (rows * columns() < matching().length) {
        rows += MORE_ROWS;
        draw();
      } else if (dry < DRY) {
        readOn();
      }
    }

    function nodeOf(it) {
      var had = cards[it.key];
      if (!had || had.sig !== str(it.sig)) {
        had = cards[it.key] = { sig: str(it.sig), node: it.make() };
        had.node.setAttribute('data-key', it.key);
      }
      return had.node;
    }

    function takeAway(node) {
      Array.prototype.forEach.call(node.querySelectorAll('audio, video'), function (m) { if (!m.paused) m.pause(); });
      grid.removeChild(node);
    }

    // Put exactly these cards in the grid, in this order, without touching the ones already there.
    function place(want) {
      var nodes = want.map(nodeOf);
      Array.prototype.slice.call(grid.children).forEach(function (n) { if (nodes.indexOf(n) < 0) takeAway(n); });
      nodes.forEach(function (n, i) { if (grid.children[i] !== n) grid.insertBefore(n, grid.children[i] || null); });
    }

    function draw() {
      if (dead) return;
      var list = matching();
      var cols = was = columns();
      var full = list.length >= ROWS * cols ? ROWS : 1;
      var rest = unread().length > 0;
      var show = list.slice(0, (open ? rows : full) * cols);
      var end = open && rows * cols >= list.length;
      // More is coming: end on a full row, not on a gap.
      if (end && rest && dry < DRY) show = list.slice(0, Math.max(cols, Math.floor(list.length / cols) * cols));
      place(show);
      if (waiting.length && !list.length) {
        for (var i = 0; i < cols; i++) grid.appendChild(decorative(h('div', 'insp-skel bz-cut')));
      }
      el.setAttribute('aria-busy', waiting.length || busy ? 'true' : 'false');

      fold.hidden = !!o.endless || (list.length <= full * cols && !rest);
      fold.textContent = open ? 'Show less' : rest ? 'Show all' : 'Show all ' + list.length;
      fold.setAttribute('data-bz-icon', open ? 'shrink' : 'all');
      fold.setAttribute('aria-expanded', open ? 'true' : 'false');

      var starting = !!o.start && !everything().length && !waiting.length && list.length > 0;
      var note = starting ? o.start.note : words;
      line.hidden = !note;
      if (line.textContent !== note) line.textContent = note;

      none.hidden = list.length > 0 || waiting.length > 0 || (rest && dry < DRY);
      none.textContent = '';
      if (!none.hidden) {
        var say = o.none(kind);
        if (typeof say === 'string') none.appendChild(h('p', '', say));
        else none.appendChild(say);
      }

      more.hidden = !(open && rest && end && (dry >= DRY || !seen));
      up.hidden = !(open && !o.endless && end && !rest && list.length > MORE_ROWS * cols);
      if (seen) {
        seen.unobserve(foot);
        if (open && (!end || (rest && dry < DRY))) seen.observe(foot);
      }
      // Too few to fill a folded panel's rows, and older work not read yet: read on until it fills.
      if (!open && !waiting.length && rest && list.length < ROWS * cols && dry < DRY) readOn();
    }

    function setOpen(on) {
      open = on;
      rows = MORE_ROWS;
      dry = 0;
      draw();
    }

    fold.addEventListener('click', function () { setOpen(!open); });
    up.addEventListener('click', function () {
      setOpen(false);
      el.scrollIntoView({ block: 'start' });
      if (!fold.hidden) fold.focus({ preventScroll: true });
    });
    more.addEventListener('click', function () { dry = 0; if (rows * columns() < matching().length) further(); else readOn(); });
    if (global.IntersectionObserver) {
      seen = new global.IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) further();
      }, { rootMargin: '900px 0px' });
    }
    if (global.ResizeObserver) {
      sizes = new global.ResizeObserver(function () { if (columns() !== was) draw(); });
      sizes.observe(grid);
    }

    return {
      el: el,
      // What `name` has for this panel. has(kind) says there is older work to read, more(kind) reads it and puts again.
      put: function (name, items, has, readMore) {
        sources[name] = { items: items, has: has, more: readMore };
        waiting = waiting.filter(function (n) { return n !== name; });
        draw();
      },
      // What it says when it has nothing to show: words, or an element.
      none: function (say) { o.none = say; draw(); },
      // One line under the name, or none.
      note: function (text) { words = str(text); draw(); },
      filter: function (k) {
        if ((k || null) === kind) return;
        kind = k || null;
        if (!o.endless) open = false;
        rows = MORE_ROWS;
        dry = 0;
        draw();
      },
      draw: draw,
      show: function (on) { el.hidden = !on; },
      destroy: function () {
        dead = true;
        if (seen) seen.disconnect();
        if (sizes) sizes.disconnect();
        Array.prototype.slice.call(grid.children).forEach(takeAway);
        cards = sources = {};
      }
    };
  }

  // "No music yet." / "No music from your team yet."
  function noneYet(where) {
    return function (kind) {
      return (kind ? 'No ' + (KINDS[kind] || KINDS.file).many : 'Nothing') + (where ? ' ' + where : '') + ' yet.';
    };
  }

  /* ---------- the person's own work, as items (no page needed) ---------- */

  // Epoch seconds or milliseconds, or a date string. Anything unreadable sorts last (0).
  function toTime(v) {
    var n;
    if (v == null || v === '') return 0;
    if (typeof v === 'number') {
      n = v;
    } else {
      var s = String(v).trim();
      if (/^\d+(\.\d+)?$/.test(s)) {
        n = Number(s);
      } else {
        var parsed = Date.parse(s);
        return isNaN(parsed) ? 0 : parsed;
      }
    }
    if (!isFinite(n) || n <= 0) return 0;
    return n < 1e11 ? n * 1000 : n;
  }

  // "today", "22 Dec", "22 Dec 2025".
  function dayOf(ts) {
    if (!ts) return '';
    var d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return 'today';
    var o = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== now.getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString(undefined, o);
  }

  function toBytes(v) {
    if (v == null || v === '') return null;
    var n = Number(v);
    return isFinite(n) && n >= 0 ? n : null;
  }

  function formatBytes(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return Math.round(bytes) + ' B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }

  function extOf(name) {
    var s = str(name);
    var dot = s.lastIndexOf('.');
    return dot < 0 || dot === s.length - 1 ? '' : s.slice(dot + 1).toLowerCase();
  }

  function baseName(path) {
    var parts = str(path).replace(/\\/g, '/').split('/');
    return parts[parts.length - 1] || '';
  }

  // The list key is not fixed: take the first array the response holds, preferring known names.
  function pickArray(data, keys) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    var i;
    for (i = 0; i < keys.length; i++) {
      if (Array.isArray(data[keys[i]])) return data[keys[i]];
    }
    for (var k in data) {
      if (Object.prototype.hasOwnProperty.call(data, k) && Array.isArray(data[k])) return data[k];
    }
    return [];
  }

  function assetKind(ct, ext) {
    if (ct.indexOf('image/') === 0) return 'photo';
    // A song saved as .mp4 or .webm is still a song: its own type says so first.
    if (ct.indexOf('audio/') === 0) return 'audio';
    // A video plays where it is (owner, 2026-12-08: "we don't even have under inspiration
    // a way to view videos … Should be able to double click or just click on play").
    if (ct.indexOf('video/') === 0) return 'video';
    if (inMap(AUDIO_EXT, ext)) return 'audio';
    if ((ct === '' || ct === 'application/octet-stream') && inMap(VIDEO_EXT, ext)) return 'video';
    if (ct.indexOf('model/') === 0 || inMap(MODEL_EXT, ext)) return '3d';
    if ((ct === '' || ct === 'application/octet-stream') && inMap(IMAGE_EXT, ext)) return 'photo';
    return 'file';
  }

  // What a file is, and its icon.
  function fileSort(ext) {
    if (ext === 'docx' || ext === 'doc') return ['Word document', 'kind-doc'];
    if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') return ['Spreadsheet', 'kind-sheet'];
    if (ext === 'pdf') return ['PDF document', 'kind-doc'];
    if (ext === 'pptx' || ext === 'ppt') return ['Presentation', 'kind-slides'];
    if (ext === 'txt' || ext === 'md') return ['Text', 'kind-doc'];
    return [ext ? ext.toUpperCase() + ' file' : 'File', 'kind-file'];
  }

  // A name BeeZilla gave its own file says when it was made, not what it is (src/lib/buzzy/fileNames.ts).
  var MADE_NAME = /^(?:art|music|video|model|model3d|clip|track)-(?:\d{4}-\d\d-\d\d|[0-9a-f-]{8}\.|(?=[a-z_-]*\d)[a-z0-9_-]{8,24}\.)/i;
  // "falcon-1-drone.png" reads as "Falcon 1 drone".
  function inWords(filename) {
    return capital(str(filename).replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[-_]+/g, ' ').trim());
  }

  function assetItem(row) {
    if (!row || typeof row !== 'object' || row.id == null || row.id === '') return null;
    var id = String(row.id);
    var file = str(row.filename).trim() || baseName(row.rel_path);
    var contentType = str(row.content_type).split(';')[0].trim().toLowerCase();
    var ext = extOf(file) || extOf(row.rel_path);
    var kind = assetKind(contentType, ext);
    var jobTitle = str(row.job_title).trim();
    var sort = kind === 'file' ? fileSort(ext) : [KINDS[kind].name, KINDS[kind].icon];
    var title = str(row.title).trim() || (MADE_NAME.test(file) ? jobTitle : inWords(file)) || sort[0];
    var ts = toTime(row.created_at) || toTime(row.updated_at);
    return {
      key: 'asset:' + id,
      kind: kind,
      kinds: [kind === 'file' ? 'document' : kind],
      id: id,
      title: title,
      file: file || title,
      url: ASSET_FILE_PREFIX + encodeURIComponent(id),
      contentType: contentType,
      ext: ext,
      icon: sort[1],
      bytes: toBytes(row.bytes),
      ts: ts,
      jobId: str(row.job_id),
      talkId: str(row.session_id),
      what: sort[0],
      sub: jobTitle && jobTitle !== title ? jobTitle : sort[0],
      more: dayOf(ts)
    };
  }

  // A made video arrives with its parts as files of the same name ("video-<job>.mp4",
  // ".jpg" its picture, ".txt" its post text). They are one piece of work: the picture
  // becomes the video's cover and neither shows as a card of its own.
  function stemOf(file) {
    return str(file).toLowerCase().replace(/\.[a-z0-9]{1,5}$/, '');
  }

  function pairVideoParts(items) {
    var videos = {};
    items.forEach(function (it) { if (it.kind === 'video') videos[stemOf(it.file)] = it; });
    return items.filter(function (it) {
      var stem = stemOf(it.file);
      var owner = it.file && it.kind !== 'video' && inMap(videos, stem) ? videos[stem] : null;
      if (owner && it.kind === 'photo') {
        if (!owner.poster) owner.poster = it.url;
        return false;
      }
      return !(owner && it.kind === 'file' && (it.ext === 'txt' || it.ext === 'md'));
    });
  }

  // whose: '' for the person's own, else the name of the team account it is in.
  function documentItem(doc, whose) {
    if (!doc || typeof doc !== 'object') return null;
    var id = str(doc.id);
    var jobId = str(doc.job_id);
    if (!id && !jobId) return null;
    var type = str(doc.type).trim().replace(/[_-]+/g, ' ');
    return {
      key: 'doc:' + (id || jobId),
      kind: 'document',
      kinds: ['document'],
      id: id || jobId,
      title: str(doc.title).trim() || 'Untitled document',
      url: whose ? '' : LIBRARY_PATH + encodeURIComponent(jobId || id),
      contentType: '',
      icon: 'kind-doc',
      bytes: null,
      ts: toTime(doc.updated_at) || toTime(doc.created_at),
      jobId: jobId,
      talkId: str(doc.session_id),
      text: str(doc.content),
      what: 'Document',
      sub: whose ? 'From ' + whose : capital(type) || 'Document',
      more: whose ? '' : str(doc.status).trim().replace(/[_-]+/g, ' ')
    };
  }

  // A video book, or a book you only listen to. Here once there is something to play; the page of all books
  // (video-book.html) shows the ones still being made too.
  function playable(b) {
    return !!b && typeof b === 'object' && !!b.id && (b.status === 'done' || Number(b.madeSeconds) > 0);
  }

  function bookItem(b) {
    var heard = b.format === 'audiobook';
    var mins = Math.max(1, Math.round((Number(b.madeSeconds) || 0) / 60));
    var what = heard ? 'Audiobook' : 'Video book';
    return {
      key: 'book:' + b.id,
      kind: 'book',
      kinds: heard ? ['book'] : ['book', 'video'],
      id: str(b.id),
      title: str(b.title).trim() || what,
      url: BOOK_PATH + encodeURIComponent(str(b.id)),
      contentType: '',
      icon: 'kind-book',
      heard: heard,
      picture: str(b.cover),
      bytes: null,
      ts: toTime(b.updatedAt),
      jobId: '',
      talkId: str(b.sessionId),
      what: what,
      made: playable(b),
      sub: what,
      more: b.status === 'done' ? mins + (mins === 1 ? ' minute' : ' minutes') : '',
      why: b.status === 'done' ? '' : str(b.line) || 'Not finished yet.'
    };
  }

  // Anything without a picture of its own shows one made in the same work: the same project's newest,
  // else the same conversation's (owner, 2026-12-23: "the inspiration page should try to find an image
  // wherever possible. So if you made a single image in something, it should use that image").
  function pairPictures(items) {
    var byJob = Object.create(null);
    var byTalk = Object.create(null);
    items.forEach(function (it) {   // newest first
      if (it.kind !== 'photo') return;
      if (it.jobId && !byJob[it.jobId]) byJob[it.jobId] = it.url;
      if (it.talkId && !byTalk[it.talkId]) byTalk[it.talkId] = it.url;
    });
    items.forEach(function (it) {
      if (it.kind === 'photo' || it.kind === 'video' || it.picture) return;
      it.picture = byJob[it.jobId] || byTalk[it.talkId] || '';
    });
    return items;
  }

  function buildItems(assetRows, documentRows, bookRows) {
    var items = pairVideoParts(assetRows.map(assetItem).filter(Boolean))
      .concat(documentRows.map(function (d) { return documentItem(d, ''); }), bookRows.filter(playable).map(bookItem)).filter(Boolean);
    items.sort(function (a, b) { return b.ts - a.ts; });
    return pairPictures(items);
  }

  function ideaItems() {
    return IDEAS.map(function (idea, i) {
      return { key: 'idea:' + i, kind: 'idea', kinds: [idea[1]], id: 'idea-' + i, title: idea[0], url: '', contentType: '', icon: 'bulb', bytes: null, ts: -i, sub: '' };
    });
  }

  /* ---------- network ---------- */

  function getJSON(url, signal) {
    if (typeof global.fetch !== 'function') {
      return Promise.reject(new Error('fetch is not available'));
    }
    var init = { credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (signal) init.signal = signal;
    // A refusal is read to its end too: left unread, the browser can keep the request open for good.
    return global.fetch(url, init).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return data;
      });
    });
  }

  // Any failure (signed out, offline, bad JSON) reads as "nothing here yet". No error is shown.
  function loadList(url, keys, signal) {
    return getJSON(url, signal).then(function (data) {
      return { rows: pickArray(data, keys), total: Number(data && data.files) || 0 };
    }, function () {
      return { rows: [], total: 0 };
    });
  }

  /* ---------- the cards of the person's own work ---------- */

  function buildCard(item) {
    var c = card({ key: item.key, kind: item.kind, icon: item.icon, title: item.title, sub: item.sub, more: item.more, name: item.what });
    var face = c.face;
    c.el.draggable = true;
    function sign() { showSign(face, item.icon); }
    if (item.kind === 'photo') {
      showPicture(face, item.url, '', sign);
    } else if (item.kind === 'video') {
      fillVideo(c.el, face, item, sign);
    } else if (item.kind === 'audio') {
      if (item.picture) showPicture(face, item.picture, '', function () { face.insertBefore(icon(item.icon, 'insp-sign'), face.firstChild); });
      else sign();
      showSong(face, item.url, item.title);
    } else {
      var words = item.text ? function () { showWords(face, item.text); } : sign;
      if (item.picture) showPicture(face, item.picture, '', words);
      else words();
    }
    if (item.kind === 'idea') {
      c.el.appendChild(actions([button('Ask BeeZilla', 'send', 'insp-ask')]));
    } else if (item.kind === 'book') {
      face.classList.add('insp-face--press');
      face.addEventListener('click', function (e) { goTo(item.url, e); });
      var go = document.createElement('a');
      go.className = 'btn-secondary';
      go.href = item.url;
      go.textContent = !item.made ? 'Open' : item.heard ? 'Listen' : 'Watch';
      go.setAttribute('data-bz-icon', !item.made ? 'open' : item.heard ? 'speaker' : 'play');
      if (item.why) c.el.appendChild(h('p', 'insp-why', item.why));
      c.el.appendChild(actions([go]));
    } else {
      face.appendChild(iconButton('insp-expand', 'Open it big', 'expand'));
    }
    return c.el;
  }

  function actions(list) {
    var row = h('div', 'insp-actions');
    list.forEach(function (b) { row.appendChild(b); });
    return row;
  }

  // The cover is the video's own first frame (or the picture made with it). Play plays it
  // right here, with its controls; a double-click (or the corner button) opens it big.
  function fillVideo(el, face, item, sign) {
    var v = document.createElement('video');
    v.className = 'insp-video';
    v.setAttribute('data-bz-player', '');
    v.preload = 'metadata';
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.draggable = false;
    if (item.poster) v.poster = item.poster;
    // "#t=0.1": the first real frame as the cover where there is no picture for it.
    v.src = item.url + (item.poster ? '' : '#t=0.1');
    v.setAttribute('aria-label', item.title);
    var play = iconButton('insp-play primary', 'Play ' + item.title, 'play');
    v.addEventListener('error', function () { sign(); });
    v.addEventListener('loadedmetadata', function () {
      var secs = Number(v.duration);
      if (secs > 0 && isFinite(secs) && !face.querySelector('.insp-dur')) {
        var m = Math.floor(secs / 60);
        var r = Math.round(secs % 60);
        if (r === 60) { m += 1; r = 0; }
        face.appendChild(decorative(h('span', 'insp-dur', m + ':' + (r < 10 ? '0' : '') + r)));
      }
    });
    v.addEventListener('pause', function () {
      if (v.ended || !v.currentTime) el.classList.remove('insp-playing');
    });
    v.addEventListener('ended', function () {
      el.classList.remove('insp-playing');
    });
    face.appendChild(v);
    face.appendChild(play);
  }

  function playInCard(root, el) {
    var v = el.querySelector('video.insp-video');
    if (!v) return;
    // One video sounds at a time on the page.
    Array.prototype.forEach.call(root.querySelectorAll('video.insp-video'), function (other) {
      if (other !== v && !other.paused) other.pause();
    });
    el.classList.add('insp-playing');
    var p = v.play();
    if (p && p.catch) p.catch(function () { /* Play can be retried using the shared controls. */ });
    try { global.BeeZillaPlayer?.mount(v)?.play.focus({ preventScroll: true }); } catch (err) { /* gone */ }
  }

  /* ---------- reading it all ---------- */

  function pageOf(state, kind) {
    var k = kind && kind !== 'book' ? kind : 'all';
    return state.pages[k] || (state.pages[k] = { read: 0, done: false });
  }

  // Older files than the ones read so far? A filter reads its own kind, so a song from last spring is found
  // without reading every picture made since.
  function hasOlder(state, kind) {
    return kind !== 'book' && !pageOf(state, null).done && !pageOf(state, kind).done;
  }

  function readFiles(state, kind) {
    var page = pageOf(state, kind);
    var seq = state.seq;
    var url = ASSETS_URL + (page.read ? '&offset=' + page.read : '') + (kind ? '&kind=' + encodeURIComponent(kind) : '');
    return loadList(url, ['items', 'assets', 'rows'], state.ctrl && state.ctrl.signal).then(function (got) {
      if (state.destroyed || seq !== state.seq) return;
      page.read += got.rows.length;
      page.done = got.rows.length < PAGE || page.read >= got.total;
      got.rows.forEach(function (row) { if (row && row.id != null) state.files[row.id] = row; });
      if (state.loaded) putWork(state);
    });
  }

  function putWork(state) {
    var rows = Object.keys(state.files).map(function (id) { return state.files[id]; });
    rows.sort(function (a, b) { return toTime(b.created_at) - toTime(a.created_at); });
    var items = buildItems(rows, state.documents, state.books);
    state.panels.history.put('work', panelItems(state, items),
      function (kind) { return hasOlder(state, kind); }, function (kind) { return readFiles(state, kind); });
  }

  // What a panel wants to know of an item. Its card is made only when it is shown.
  function panelItems(state, items) {
    return items.map(function (it) {
      state.index[it.key] = it;
      return { key: it.key, sig: [it.title, it.sub, it.more, it.why, it.picture, it.poster].join('\u0001'), kinds: it.kinds, ts: it.ts, make: function () { return buildCard(it); } };
    });
  }

  // The documents of every team account they are in (their own account comes first in the list).
  function readTeams(state) {
    var seq = state.seq;
    var signal = state.ctrl && state.ctrl.signal;
    return loadList(TEAMS_URL, ['accounts'], signal).then(function (got) {
      var teams = got.rows.slice(1, 7).filter(function (a) { return a && a.accountId; });
      return Promise.all(teams.map(function (a) {
        var who = str(a.name).trim().split(/\s+/)[0] || 'your team';
        return loadList(DOCUMENTS_URL + encodeURIComponent(a.accountId), ['documents'], signal).then(function (docs) {
          return docs.rows.map(function (d) { return documentItem(d, who); }).filter(Boolean);
        });
      }));
    }).then(function (lists) {
      if (state.destroyed || seq !== state.seq) return;
      state.panels.team.put('papers', panelItems(state, [].concat.apply([], lists)));
    });
  }

  function refresh(state) {
    if (state.destroyed) return Promise.resolve();
    state.seq += 1;
    var seq = state.seq;
    if (state.ctrl && state.ctrl.abort) state.ctrl.abort();
    state.ctrl = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    state.pages = {};
    state.files = {};
    state.loaded = false;
    var signal = state.ctrl && state.ctrl.signal;
    function mine() { return !state.destroyed && seq === state.seq; }
    readTeams(state);
    // The books join the rest when they come: a slow answer about them never holds back the files.
    loadList(BOOKS_URL, ['books'], signal).then(function (got) {
      if (!mine()) return;
      state.books = got.rows;
      if (state.loaded) putWork(state);
      if (state.onBooks) state.onBooks(state.books.some(playable));
    });
    return Promise.all([
      readFiles(state, null),
      loadList(DOCUMENTS_URL + 'self', ['documents', 'rows', 'items'], signal)
    ]).then(function (results) {
      if (!mine()) return;
      state.documents = results[1].rows;
      state.loaded = true;
      putWork(state);
    });
  }

  function destroy(state) {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.ctrl && state.ctrl.abort) state.ctrl.abort();
    closeViewer(state, false);
    ['team', 'history', 'community'].forEach(function (name) { state.panels[name].destroy(); });
    if (state.root.parentNode) state.root.parentNode.removeChild(state.root);
    state.index = {};
  }

  /* ---------- events on the page ---------- */

  function cardFromEvent(state, e) {
    var el = elementOf(e.target);
    var c = el && el.closest ? el.closest('.insp-card') : null;
    return c && state.root.contains(c) ? c : null;
  }

  // The item a card stands for; a shared board's card isn't one of these (open-boards.js).
  function itemOf(state, c) {
    var key = c ? c.getAttribute('data-key') : '';
    return inMap(state.index, str(key)) ? state.index[key] : null;
  }

  function goTo(url, e) {
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) {
      global.open(url, '_blank', 'noopener');
    } else {
      global.location.href = url;
    }
  }

  function openItem(state, item, from, e) {
    if (item.kind === 'book') goTo(item.url, e);
    else openViewer(state, item, from);
  }

  var OWN_CLICKS = 'audio, video, a, input, select, textarea, button, label, .bzw, .bz-player-controls';

  function onRootClick(state, e) {
    var el = elementOf(e.target);
    var c = cardFromEvent(state, e);
    var item = itemOf(state, c);
    if (!item || !el || !el.closest) return;
    if (el.closest('.insp-ask')) {
      if (state.onPrompt) state.onPrompt(item.title);
      return;
    }
    var expand = el.closest('.insp-expand');
    if (expand) {
      openViewer(state, item, expand);
      return;
    }
    if (el.closest('.insp-play')) {
      playInCard(state.root, c);
      return;
    }
    // Shared media controls and other interactive elements keep their own clicks.
    if (el.closest(OWN_CLICKS)) return;
    // A click on the card itself points at the Idea Board (the strip came up on press).
    // Without the board on this page it opens as it always did.
    if (global.bzDirectToBoard) return;
    if (item.kind === 'idea') {
      if (state.onPrompt) state.onPrompt(item.title);
      return;
    }
    openItem(state, item, c, e);
  }

  // A double-click opens a video big and plays it (owner, 2026-12-08: "Should be able to
  // double click or just click on play to play a video. You can expand it and play it").
  // Its controls keep their own double-clicks (full screen).
  function onRootDblClick(state, e) {
    var el = elementOf(e.target);
    if (!el || !el.closest || el.closest('button, a, input, select, textarea, label, .bzw, .bz-player-controls, .insp-playing video')) return;
    var c = cardFromEvent(state, e);
    var item = itemOf(state, c);
    if (!item || item.kind !== 'video') return;
    var playing = c.querySelector('video.insp-video');
    if (playing && !playing.paused) playing.pause();
    e.preventDefault();
    openViewer(state, item, c);
  }

  function onRootKeydown(state, e) {
    if (e.key !== 'Enter') return;
    var c = cardFromEvent(state, e);
    var item = itemOf(state, c);
    if (!item || elementOf(e.target) !== c) return;
    e.preventDefault();
    if (item.kind === 'idea') {
      if (state.onPrompt) state.onPrompt(item.title);
      return;
    }
    openItem(state, item, c, null);
  }

  function boardCard(item) {
    if (item.kind === 'idea') return { kind: 'note', title: 'Idea', body: item.title };
    if (item.kind === 'book') return { kind: 'link', title: item.title, url: global.location.origin + item.url };
    if (item.kind === 'document' && !item.url) return { kind: 'note', title: item.title, body: plainWords(item.text).slice(0, 600) };
    return { kind: item.kind, id: item.id, title: item.title, url: item.url, contentType: item.contentType };
  }

  function onRootDragStart(state, e) {
    var c = cardFromEvent(state, e);
    var item = itemOf(state, c);
    if (!item || !e.dataTransfer) return;
    try {
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('application/x-beezilla-card', JSON.stringify(boardCard(item)));
      e.dataTransfer.setData('text/plain', item.title);
    } catch (err) {
      // Some browsers refuse a custom type; the drag then carries whatever they accept.
    }
    c.classList.add('insp-dragging');
  }

  // Owner, 2026-11-20: "the default when you hover over something in Inspiration should
  // be the drag [hand], not the click one… It should direct you to move it to the
  // whiteboard the moment you click on it." Pressing a card shows where it goes (the
  // drop strip, voice-stage.js); letting go without dragging leaves the strip up a
  // moment, and clicking the strip puts the card there. The corner button still opens
  // it big; Enter opens it from the keyboard.
  function onRootPointerDown(state, e) {
    if (e.button !== 0 || !global.bzDirectToBoard) return;
    var el = elementOf(e.target);
    if (!el || !el.closest || el.closest(OWN_CLICKS)) return;
    var c = cardFromEvent(state, e);
    var item = itemOf(state, c);
    if (item) global.bzDirectToBoard(boardCard(item), { from: c });
  }

  function onRootDragEnd(state) {
    Array.prototype.forEach.call(state.root.querySelectorAll('.insp-dragging'), function (c) { c.classList.remove('insp-dragging'); });
  }

  /* ---------- viewer (open it big) ---------- */

  // A document as a page to read: headings and paragraphs, nothing else.
  function pageOfText(text) {
    var page = h('div', 'insp-page bz-cut');
    str(text).slice(0, 60000).split(/\n{2,}|\n(?=\s{0,3}(?:#{1,6}|[-*+]|\d+[.)])\s)/).forEach(function (part) {
      var heading = /^\s{0,3}#{1,6}\s/.test(part);
      var item = /^\s{0,3}(?:[-*+]|\d+[.)])\s/.test(part);
      var words = plainWords(part);
      if (words) page.appendChild(h(heading ? 'h3' : 'p', item ? 'insp-page-item' : '', words));
    });
    return page;
  }

  function viewerContent(item) {
    var wrap = h('div', 'insp-viewer');
    var meta = [item.what, item.sub === item.what ? '' : item.sub, item.more, formatBytes(item.bytes)].filter(Boolean).join(' · ');
    function about() { if (meta) wrap.appendChild(h('p', 'insp-viewer-meta', meta)); }

    // The picture from the same work, big; the sign for this kind of file when there is none.
    function pictureOr(sign) {
      if (!item.picture) return sign;
      var pic = document.createElement('img');
      pic.className = 'insp-viewer-img insp-viewer-img--cover bz-cut';
      pic.alt = '';
      pic.decoding = 'async';
      pic.addEventListener('error', function () { if (pic.parentNode) pic.parentNode.replaceChild(sign, pic); });
      pic.src = item.picture;
      return pic;
    }

    if (item.kind === 'photo') {
      var img = document.createElement('img');
      img.className = 'insp-viewer-img bz-cut';
      img.alt = item.title;
      img.decoding = 'async';
      img.src = item.url;
      wrap.appendChild(img);
      about();
    } else if (item.kind === 'video') {
      var vid = document.createElement('video');
      vid.className = 'insp-viewer-video';
      vid.setAttribute('data-bz-player', '');
      vid.autoplay = true;   // the big view starts playing, as it did before the shared player
      vid.playsInline = true;
      vid.setAttribute('playsinline', '');
      vid.preload = 'auto';
      if (item.poster) vid.poster = item.poster;
      vid.src = item.url;
      vid.setAttribute('aria-label', item.title);
      wrap.appendChild(vid);
      about();
      wrap.appendChild(mainLink(item.url, 'Download video', item.file));
    } else if (item.kind === 'audio') {
      wrap.appendChild(pictureOr(icon(item.icon, 'insp-sign insp-sign--big')));
      wrap.appendChild(makeAudio(item.url, 'insp-audio insp-audio--big', item.title));
      about();
      wrap.appendChild(mainLink(item.url, 'Download song', item.file));
    } else if (item.kind === 'document') {
      if (item.picture || !item.text) wrap.appendChild(pictureOr(icon(item.icon, 'insp-sign insp-sign--big')));
      if (item.text) wrap.appendChild(pageOfText(item.text));
      about();
      if (item.url) wrap.appendChild(mainLink(item.url, 'Open in Library', ''));
    } else {
      wrap.appendChild(pictureOr(icon(item.icon, 'insp-sign insp-sign--big')));
      about();
      wrap.appendChild(mainLink(item.url, item.kind === '3d' ? 'Download model' : 'Download file', item.file));
    }
    return wrap;
  }

  function focusablesIn(node) {
    return Array.prototype.slice.call(node.querySelectorAll(FOCUSABLE));
  }

  function lockScroll(state) {
    if (state.scrollLocked) return;
    state.scrollLocked = true;
    state.savedOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
  }

  function unlockScroll(state) {
    if (!state.scrollLocked) return;
    state.scrollLocked = false;
    document.documentElement.style.overflow = state.savedOverflow;
  }

  function openViewer(state, item, returnEl) {
    if (state.destroyed) return;
    closeViewer(state, false);
    uid += 1;
    var titleId = 'insp-viewer-title-' + uid;

    var overlay = h('div', 'insp-overlay insp-theme');
    var dialog = h('div', 'insp-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', titleId);
    dialog.tabIndex = -1;

    var head = h('div', 'insp-dialog-head');
    var heading = h('h2', 'insp-dialog-title', item.title);
    heading.id = titleId;
    var minimiseBtn = iconButton('insp-dlg-btn insp-dlg-min', 'Minimise', 'minimise');
    var closeBtn = iconButton('insp-dlg-btn insp-dlg-close', 'Close', 'close');
    head.appendChild(heading);
    head.appendChild(minimiseBtn);
    head.appendChild(closeBtn);

    var body = h('div', 'insp-dialog-body');
    body.appendChild(viewerContent(item));

    dialog.appendChild(head);
    dialog.appendChild(body);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    state.viewer = {
      item: item,
      overlay: overlay,
      dialog: dialog,
      mini: null,
      minimised: false,
      returnEl: returnEl || null
    };
    minimiseBtn.addEventListener('click', function () {
      minimiseViewer(state);
    });
    closeBtn.addEventListener('click', function () {
      closeViewer(state, true);
    });
    document.addEventListener('keydown', state.handlers.key, true);
    document.addEventListener('focusin', state.handlers.focusin, false);
    lockScroll(state);
    dialog.focus({ preventScroll: true });
  }

  function closeViewer(state, restoreFocus) {
    var v = state.viewer;
    if (!v) return;
    state.viewer = null;
    document.removeEventListener('keydown', state.handlers.key, true);
    document.removeEventListener('focusin', state.handlers.focusin, false);
    if (v.overlay.parentNode) v.overlay.parentNode.removeChild(v.overlay);
    if (v.mini && v.mini.parentNode) v.mini.parentNode.removeChild(v.mini);
    unlockScroll(state);
    if (restoreFocus && v.returnEl && document.documentElement.contains(v.returnEl) &&
        typeof v.returnEl.focus === 'function') {
      v.returnEl.focus({ preventScroll: true });
    }
  }

  function minimiseViewer(state) {
    var v = state.viewer;
    if (!v || v.minimised) return;
    v.minimised = true;
    v.overlay.hidden = true;
    unlockScroll(state);
    var mini = button('', v.item.icon, 'insp-mini insp-theme');
    mini.title = 'Restore';
    mini.setAttribute('aria-label', 'Restore: ' + v.item.title);
    mini.appendChild(h('span', 'insp-mini-title', v.item.title));
    mini.addEventListener('click', function () {
      restoreViewer(state);
    });
    document.body.appendChild(mini);
    v.mini = mini;
    mini.focus({ preventScroll: true });
  }

  function restoreViewer(state) {
    var v = state.viewer;
    if (!v || !v.minimised) return;
    v.minimised = false;
    if (v.mini && v.mini.parentNode) v.mini.parentNode.removeChild(v.mini);
    v.mini = null;
    v.overlay.hidden = false;
    lockScroll(state);
    v.dialog.focus({ preventScroll: true });
  }

  // Escape closes. While the viewer is open, Tab stays inside it.
  function onDocumentKey(state, e) {
    var v = state.viewer;
    if (!v) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      e.stopPropagation();
      closeViewer(state, true);
      return;
    }
    if (e.key !== 'Tab' || v.minimised) return;
    var items = focusablesIn(v.dialog);
    if (items.length === 0) {
      e.preventDefault();
      v.dialog.focus({ preventScroll: true });
      return;
    }
    var first = items[0];
    var last = items[items.length - 1];
    var active = document.activeElement;
    var inside = v.dialog.contains(active);
    if (e.shiftKey) {
      if (!inside || active === first || active === v.dialog) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (!inside || active === last) {
      e.preventDefault();
      first.focus({ preventScroll: true });
    }
  }

  function onDocumentFocusIn(state, e) {
    var v = state.viewer;
    if (!v || v.minimised || v.dialog.contains(e.target)) return;
    var items = focusablesIn(v.dialog);
    var target = items[0] || v.dialog;
    target.focus({ preventScroll: true });
  }

  /* ---------- mount ---------- */

  function mount(el, opts) {
    if (!el || el.nodeType !== 1) {
      throw new TypeError('BeeZillaInspiration.mount needs a DOM element');
    }
    var options = opts || {};
    var root = h('div', 'insp-root insp-theme');
    var boards = global.BeeZillaOpenBoards ? ['boards'] : [];   // open-boards.js answers for these
    var state = {
      root: root,
      onPrompt: typeof options.onPrompt === 'function' ? options.onPrompt : null,
      onBooks: typeof options.onBooks === 'function' ? options.onBooks : null,
      panels: null,
      index: {},
      files: {},
      pages: {},
      documents: [],
      books: [],
      loaded: false,
      destroyed: false,
      seq: 0,
      ctrl: null,
      viewer: null,
      scrollLocked: false,
      savedOverflow: '',
      handlers: null
    };
    state.panels = {
      team: makePanel({ id: 'team', title: 'From your team', from: ['papers'].concat(boards), none: noneYet('from your team') }),
      history: makePanel({
        id: 'history', title: 'From your history', from: ['work'].concat(boards), none: noneYet(''),
        start: { note: 'Finished work shows up here. Something to ask for:', items: panelItems(state, ideaItems()) }
      }),
      community: makePanel({ id: 'community', title: 'From the greater community', from: boards, endless: true, none: noneYet('here') })
    };
    ['team', 'history', 'community'].forEach(function (name) { root.appendChild(state.panels[name].el); });
    state.handlers = {
      key: function (e) {
        onDocumentKey(state, e);
      },
      focusin: function (e) {
        onDocumentFocusIn(state, e);
      }
    };
    root.addEventListener('click', function (e) {
      onRootClick(state, e);
    });
    root.addEventListener('keydown', function (e) {
      onRootKeydown(state, e);
    });
    root.addEventListener('dblclick', function (e) {
      onRootDblClick(state, e);
    });
    root.addEventListener('pointerdown', function (e) {
      onRootPointerDown(state, e);
    });
    root.addEventListener('dragstart', function (e) {
      onRootDragStart(state, e);
    });
    root.addEventListener('dragend', function () {
      onRootDragEnd(state);
    });
    el.appendChild(root);
    ['team', 'history', 'community'].forEach(function (name) { state.panels[name].draw(); });
    refresh(state);

    return {
      panels: state.panels,
      refresh: function () {
        return refresh(state);
      },
      destroy: function () {
        destroy(state);
      },
      filter: function (kind) {
        ['team', 'history', 'community'].forEach(function (name) { state.panels[name].filter(kind); });
      }
    };
  }

  // What open-boards.js builds its cards from, so every card on the page is made the same way.
  global.BeeZillaInspiration = {
    mount: mount,
    parts: { card: card, picture: showPicture, notes: showNotes, sign: showSign, song: showSong, actions: actions, corner: iconButton,
      book: function (b) { return buildCard(bookItem(b)); } }
  };
})(typeof window !== 'undefined' ? window : this);
