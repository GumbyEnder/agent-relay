export type SoundtrackPreference = { volume?: number; stopped?: boolean };

/** Try audible autoplay, then retry on interaction without overriding a mute. */
export function attachSoundtrack(
  audio: HTMLAudioElement,
  onPlayingChange: (playing: boolean) => void,
  eventTarget: EventTarget = document,
  preference: SoundtrackPreference = {},
) {
  let enabled = !preference.stopped;
  let active = true;
  let lastScrollAttempt = -Infinity;
  const interactions = new AbortController();
  const mediaEvents = new AbortController();

  const isPlaying = () => !audio.paused && !audio.muted && !audio.ended;
  const sync = () => {
    if (active) onPlayingChange(isPlaying());
  };
  const play = () => {
    if (!active || !enabled) return;
    audio.muted = false;
    void audio.play().then(sync, sync);
  };
  const started = () => {
    if (!enabled) audio.pause();
    if (isPlaying()) interactions.abort();
    sync();
  };
  const retry = (event: Event) => {
    // Let the explicit button decide whether to play or mute, exactly once.
    if (
      (event.target as Element | null)?.closest?.('[data-soundtrack-controls]')
    ) {
      return;
    }
    if (isPlaying()) return;
    if (event.type === 'scroll' || event.type === 'wheel') {
      const now = Date.now();
      if (now - lastScrollAttempt < 250) return;
      lastScrollAttempt = now;
    }
    play();
  };

  audio.volume = Number.isFinite(preference.volume)
    ? Math.max(0.01, Math.min(1, preference.volume!))
    : 0.12;
  audio.muted = !enabled;
  audio.autoplay = enabled;
  audio.addEventListener('playing', started, { signal: mediaEvents.signal });
  for (const event of ['pause', 'ended', 'volumechange', 'error']) {
    audio.addEventListener(event, sync, { signal: mediaEvents.signal });
  }
  // Scroll alone is not activation in every browser. Keep tap/click/keyboard
  // retries attached until playback succeeds, rather than after the first try.
  for (const event of [
    'scroll',
    'wheel',
    'pointerdown',
    'pointerup',
    'touchstart',
    'touchend',
    'click',
    'keydown',
  ]) {
    eventTarget.addEventListener(event, retry, {
      capture: true,
      passive: true,
      signal: interactions.signal,
    });
  }
  play();
  sync();

  return {
    setVolume(volume: number) {
      if (!active) return;
      audio.volume = Math.max(0.01, Math.min(1, volume));
      enabled = true;
      audio.autoplay = true;
      play();
    },
    stop() {
      enabled = false;
      audio.autoplay = false;
      audio.muted = true;
      audio.pause();
      sync();
    },
    toggle() {
      if (isPlaying()) {
        enabled = false;
        audio.autoplay = false;
        audio.pause();
        sync();
      } else {
        enabled = true;
        audio.autoplay = true;
        play();
      }
    },
    destroy() {
      active = false;
      interactions.abort();
      mediaEvents.abort();
      audio.autoplay = false;
      audio.pause();
    },
  };
}
