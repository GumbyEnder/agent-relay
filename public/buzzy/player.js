/* Shared square player. Mounting preserves the original media element and its listeners. */
(function () {
  "use strict";
  if (window.BeeZillaPlayer) return;
  const selector = 'audio[data-bz-player],video[data-bz-player]';
  const mounted = new WeakMap();
  const owners = new WeakMap();
  const icons = {
    Play:"M6 3v18l15-9z", Pause:"M5 4h5v16H5zM14 4h5v16h-5z",
    Mute:"M3 8h5l5-4v16l-5-4H3zM16 8q4 4 0 8l-1-1q3-3 0-6zM19 5q7 7 0 14l-1-1q6-6 0-12z", Unmute:"M3 8h5l5-4v16l-5-4H3zM16 8l6 7-1 1-6-7zM21 7l1 1-6 8-1-1z",
    "Full screen":"M3 3h7v2H5v5H3zm11 0h7v7h-2V5h-5zM3 14h2v5h5v2H3zm16 0h2v7h-7v-2h5z",
    "Exit full screen":"M3 8h5V3h2v7H3zm11-5h2v5h5v2h-7zM3 14h7v7H8v-5H3zm11 0h7v2h-5v5h-2z"
  };
  const make = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });
  // Phones that keep loudness on their own buttons ignore it here, so no dead slider is shown.
  const canSetVolume = (() => { const a = document.createElement("audio"); a.volume = 0.5; return a.volume === 0.5; })();
  function label(button, name) {
    if (button.getAttribute("aria-label") === name) return;
    button.title = name;
    button.setAttribute("aria-label", name);
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="' + icons[name] + '"/></svg>';
  }
  function button(action) {
    const b = make("button", "bz-player-button");
    b.type = "button";
    // Said out loud so Safari focuses the button on a click, not (and so selects) the card around it.
    b.setAttribute("tabindex", "0");
    b.addEventListener("click", action);
    return b;
  }
  function slider(name, step) {
    const shell = make("label", "bz-player-slider");
    const b = make("input", "bz-player-range");
    b.type = "range"; b.min = 0; b.max = 100; b.step = step;
    b.setAttribute("aria-label", name);
    b.setAttribute("data-bz-native", "");   // player.css draws it, not the general slider rule in shapes.css
    b.setAttribute("tabindex", "0");
    shell.append(b);
    return { shell, b };
  }
  function seconds(t) {
    t = Number.isFinite(t) ? Math.floor(t) : 0;
    const hh = Math.floor(t / 3600), mm = Math.floor(t % 3600 / 60);
    return (hh ? hh + ":" + String(mm).padStart(2,"0") : mm) + ":" + String(t % 60).padStart(2,"0");
  }
  // If only the media moves, take its existing panel and waveform along.
  // Unwrap unrelated replacement nodes before the old frame is moved or parked.
  function unwrapOthers(media, state) {
    if (!state.frame.parentElement) return;
    for (const child of Array.from(state.frame.childNodes)) {
      if (child !== media && child !== state.panel) state.frame.before(child);
    }
  }
  function place(media, state) {
    if (!media.parentElement || media.parentElement === state.frame) return;
    unwrapOthers(media, state);
    media.before(state.frame);
    state.frame.prepend(media);
  }
  function mount(media) {
    const existing = mounted.get(media);
    if (existing) {
      place(media, existing);
      return existing.api;
    }
    // Waveform players can mount under a parent before that parent is connected.
    // Do not steal a bare detached element if it has nowhere to put a wrapper.
    if (!media.parentElement) return null;
    if (media.localName === "video") media.playsInline = true;
    const frame = make("div", "bz-player");
    const panel = make("div", "bz-player-controls");
    panel.setAttribute("role","group");
    panel.setAttribute("aria-label", media.getAttribute("aria-label") || (media.localName === "video" ? "Video controls" : "Audio controls"));
    const status = make("span", "bz-player-status");
    status.role = "status";
    const time = make("span", "bz-player-time");
    const seek = slider("Playback position", 0.1);
    const volume = slider("Volume", 5);
    seek.shell.classList.add("bz-player-seek");
    volume.shell.classList.add("bz-player-volume");
    if (!canSetVolume) volume.shell.style.display = "none";
    const toggle = () => {
      status.textContent = "";
      if (!media.paused) { media.pause(); return; }
      // A pause pressed while the file is still loading ends the wait; that is not a failure.
      media.play().catch(e => { if (e?.name !== "AbortError") status.textContent = "Playback could not start."; });
    };
    const play = button(toggle);
    const mute = button(() => {
      // Silent because the volume is at nothing: one press brings the sound back, muted or not.
      if (!media.volume) { media.volume = 1; media.muted = false; }
      else media.muted = !media.muted;
    });
    const skip = by => { media.currentTime = Math.min(media.duration, Math.max(0, media.currentTime + by)); };
    const isVideo = media.localName === "video";
    const framed = !!(frame.requestFullscreen && document.fullscreenEnabled);
    // An iPhone can only put the video itself in full screen.
    const phoneFull = isVideo && !framed && typeof media.webkitEnterFullscreen === "function";
    const toggleFull = async () => {
      status.textContent = "";
      try {
        if (phoneFull) media.webkitEnterFullscreen();
        else if (document.fullscreenElement === frame) await document.exitFullscreen();
        else await frame.requestFullscreen();
      } catch { status.textContent = "Full screen is unavailable."; }
    };
    const fullscreen = isVideo && (framed || phoneFull) ? button(toggleFull) : null;
    function sync() {
      const d = media.duration;
      const canSeek = Number.isFinite(d) && d > 0;
      const f = canSeek ? (100 * media.currentTime / d) : 0;
      const v = media.muted ? 0 : 100 * media.volume;
      seek.b.disabled = !canSeek; seek.b.value = f; volume.b.value = v;
      seek.shell.style.setProperty("--fill", f + "%"); volume.shell.style.setProperty("--fill", v + "%");
      seek.b.setAttribute("aria-valuetext", seconds(media.currentTime) + " of " + (canSeek ? seconds(d) : "unknown duration"));
      volume.b.setAttribute("aria-valuetext", Math.round(v) + "%");
      time.textContent = seconds(media.currentTime) + " / " + (canSeek ? seconds(d) : "–");
      label(play, media.paused || media.ended ? "Play" : "Pause");
      label(mute, media.muted || !media.volume ? "Unmute" : "Mute");
      if (fullscreen) label(fullscreen, document.fullscreenElement === frame ? "Exit full screen" : "Full screen");
    }
    seek.b.addEventListener("input", () => {
      if (!seek.b.disabled) media.currentTime = media.duration * Number(seek.b.value) / 100;
    });
    // The arrow keys move five seconds; the slider's own step would be a thousandth of the track.
    seek.b.addEventListener("keydown", e => {
      const jump = e.key === "ArrowRight" || e.key === "ArrowUp" ? 5 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -5 : 0;
      if (!jump || seek.b.disabled || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      skip(jump);
    });
    // The picture itself still works as it did: a click plays or pauses, two clicks fill the screen.
    if (isVideo) {
      // Focusable, as it was with the browser's controls: else a tap on it focuses (and selects) the card.
      if (!media.hasAttribute("tabindex")) media.tabIndex = -1;
      media.addEventListener("click", e => { if (!e.defaultPrevented) toggle(); });
      media.addEventListener("dblclick", e => { if (!e.defaultPrevented && fullscreen) toggleFull(); });
      // After a click the picture has the keys: Space and the side arrows still work there.
      // On the Idea Board they stay the board's (Space moves it).
      media.addEventListener("keydown", e => {
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || frame.closest?.(".wb-card")) return;
        const jump = e.key === "ArrowRight" ? 5 : e.key === "ArrowLeft" ? -5 : 0;
        if (e.key !== " " && !(jump && Number.isFinite(media.duration))) return;
        e.preventDefault();
        if (jump) skip(jump);
        else if (!e.repeat) toggle();
      });
    }
    volume.b.addEventListener("input", () => {
      media.volume = Number(volume.b.value) / 100;
      media.muted = false;
    });
    for (const ev of ["pointerdown","pointerup","keydown","keyup","click","dblclick"]) {
      panel.addEventListener(ev, e => {
        // The surrounding window owns Escape. In full screen, leave it to the browser.
        if (ev === "keydown" && e.key === "Escape" && !document.fullscreenElement) return;
        e.stopPropagation();
      });
    }
    panel.addEventListener("dragstart", e => { e.preventDefault(); e.stopPropagation(); });
    // A card that can be dragged away (Inspiration) would take a drag on the bar for itself.
    panel.addEventListener("pointerdown", () => {
      const holder = frame.closest?.('[draggable="true"]');
      if (!holder) return;
      holder.draggable = false;
      const give = () => {
        holder.draggable = true;
        window.removeEventListener("pointerup", give, true);
        window.removeEventListener("pointercancel", give, true);
      };
      window.addEventListener("pointerup", give, true);
      window.addEventListener("pointercancel", give, true);
    });
    for (const ev of ["play","pause","ended","loadedmetadata","durationchange","emptied","timeupdate","seeked","volumechange","fullscreenchange"]) {
      media.addEventListener(ev, sync);
    }
    frame.addEventListener("fullscreenchange", sync);
    const addWave = () => {
      if (!media.hasAttribute("data-bz-wave") || !window.BeeZillaWave?.decorate || seek.shell.querySelector("canvas")) return;
      seek.shell.prepend(window.BeeZillaWave.decorate(media));
      seek.shell.classList.add("bz-player-has-wave");
    };
    const api = { play };
    const state = { frame, panel, api, addWave };
    mounted.set(media, state);
    owners.set(frame, media);
    frame.append(panel);
    place(media, state);
    // Mute, volume and full screen stay together when a narrow card wraps the row.
    const extras = make("span", "bz-player-extras");
    extras.append(mute, volume.shell);
    if (fullscreen) extras.append(fullscreen);
    panel.append(play, seek.shell, time, extras, status);
    addWave();
    sync();
    return api;
  }
  function scan(root) {
    if (root.matches?.(selector)) mount(root);
    root.querySelectorAll?.(selector).forEach(mount);
  }
  window.BeeZillaPlayer = { mount };
  window.addEventListener("bz-wave-ready", () => document.querySelectorAll(selector).forEach(media => {
    mounted.get(media)?.addWave();
  }));
  new MutationObserver(changes => {
    // Reconcile only an affected owned frame, before scanning replacement media.
    for (const change of changes) {
      if (change.type !== "childList" || !change.removedNodes.length) continue;
      const frame = change.target;
      const media = owners.get(frame);
      if (!media || media.parentElement === frame) continue;
      const state = mounted.get(media);
      if (media.isConnected && media.matches(selector)) place(media, state);
      else {
        unwrapOthers(media, state);
        // Keep the instance in the WeakMap. If this exact media returns there is
        // no second set of listeners, new waveform, or lost playback state.
        frame.remove();
      }
    }
    for (const change of changes) {
      if (change.type === "attributes") scan(change.target);
      else for (const node of change.addedNodes) if (node.nodeType === 1 && node.isConnected) scan(node);
    }
  }).observe(document.documentElement,{ childList:true, subtree:true,attributes:true,attributeFilter:["data-bz-player"] });
  scan(document);
})();
