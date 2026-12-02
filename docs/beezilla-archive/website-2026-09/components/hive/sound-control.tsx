'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Download, Volume2, VolumeX } from 'lucide-react';
import {SiteDownload} from '@/components/site-download/site-download';
import { attachSoundtrack } from '@/lib/soundtrack';
import type { SoundtrackPreference } from '@/lib/soundtrack';
import s from './sound-control.module.css';

const levels = Array.from({ length: 12 }, (_, index) => 1 + index * 9);
const colors = ['#ec4444', '#ed5b3f', '#ee743e', '#ef913e', '#efaa40', '#eec344', '#d4cc43', '#aecb48', '#85c74c', '#61bf52', '#42b75d', '#32ad68'];

export function JourneySound() {
  const audioRef = useRef<HTMLAudioElement>(null);
  const controls = useRef<ReturnType<typeof attachSoundtrack> | null>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const held = useRef(false);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const helpId = useId();
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(12);
  const [outside, setOutside] = useState(false);

  useEffect(() => {
    const audio = audioRef.current!;
    const preference: SoundtrackPreference = {};
    try {
      const saved = JSON.parse(localStorage.getItem('beezilla-sound') || 'null');
      if (saved && Number.isFinite(saved.volume)) preference.volume = saved.volume / 100;
      preference.stopped = saved?.stopped === true;
    } catch { /* Storage may be unavailable in private browsing. */ }
    // Restore stopped intent before the player can request autoplay.
    const player = attachSoundtrack(audio, setPlaying, document, preference);
    controls.current = player;
    const syncVolume = () => setVolume(Math.round(audio.volume * 100));
    audio.addEventListener('volumechange', syncVolume);
    syncVolume();
    return () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      held.current = false;
      controls.current = null;
      audio.removeEventListener('volumechange', syncVolume);
      player.destroy();
    };
  }, []);

  const remember = (stopped: boolean, amount: number) => {
    try { localStorage.setItem('beezilla-sound', JSON.stringify({ volume: amount, stopped })); } catch { /* Optional preference. */ }
  };
  const set = (amount: number) => {
    const next = Math.max(1, Math.min(100, Math.round(amount)));
    controls.current?.setVolume(next / 100);
    setVolume(next);
    remember(false, next);
  };
  const stop = () => {
    controls.current?.stop();
    remember(true, Math.round((audioRef.current?.volume ?? .12) * 100));
    setOutside(false);
  };
  const end = () => {
    held.current = false;
    setOutside(false);
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = null;
  };
  const move = (clientX: number) => {
    const bounds = sliderRef.current!.getBoundingClientRect();
    if (clientX < bounds.left - 18) {
      setOutside(true);
      if (!stopTimer.current) stopTimer.current = setTimeout(() => {
        stopTimer.current = null;
        stop();
        held.current = false;
      }, 650);
    } else {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      stopTimer.current = null;
      setOutside(false);
      const index = Math.max(0, Math.min(levels.length - 1, Math.floor((clientX - bounds.left) / bounds.width * levels.length)));
      set(levels[index]);
    }
  };
  const selectedIndex = levels.reduce((closest, level, index) => Math.abs(level - volume) < Math.abs(levels[closest] - volume) ? index : closest, 0);

  return <>
    <SiteDownload/>
    <audio ref={audioRef} src="/audio/our-future-utho-riley.m4a" preload="auto" playsInline loop data-soundtrack>
      <track kind="captions" src="/audio/our-future-captions.vtt" srcLang="en" label="Music description" default />
    </audio>
    <div className={s.sound} data-soundtrack-controls data-playing={playing}>
      <button type="button" className={s.soundIcon} aria-label={playing ? 'Soundtrack playing. Choose a volume bar.' : 'Play soundtrack'} title={playing ? 'Choose a volume bar' : 'Play music'} onClick={() => set(volume)} data-soundtrack-toggle>
        {playing ? <Volume2 size={17} aria-hidden="true" /> : <VolumeX size={17} aria-hidden="true" />}
      </button>
      <div className={s.volumeArea}>
        <div className={s.bars} data-volume-bars>
          {levels.map((level, index) => <span key={level} className={s.barTarget} data-volume-bar={level} aria-hidden="true"><span className={s.bar} data-lit={playing && index <= selectedIndex || undefined} data-selected={index === selectedIndex || undefined} style={{'--bar-height':`${6 + index * 1.8}px`, '--bar-color':colors[index]} as CSSProperties} /></span>)}
          <input ref={sliderRef} className={s.rangeInput} type="range" min={1} max={100} step={1} value={volume} onChange={e => set(Number(e.currentTarget.value))} aria-label="Music volume" aria-valuetext={playing ? `${volume} percent` : `Music stopped, saved volume ${volume} percent`} aria-describedby={helpId} data-volume-slider
          onPointerDown={e => { e.preventDefault(); e.currentTarget.focus(); held.current = true; e.currentTarget.setPointerCapture(e.pointerId); move(e.clientX); }}
          onPointerMove={e => { if (held.current) move(e.clientX); }}
          onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
          onKeyDown={e => {
            if (['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'Home', 'End', 'm', 'M', 'Escape', 'Enter', ' '].includes(e.key)) e.preventDefault();
            if (['ArrowLeft', 'ArrowDown'].includes(e.key)) set([...levels].reverse().find(level => level < volume) ?? 1);
            if (['ArrowRight', 'ArrowUp'].includes(e.key)) set(levels.find(level => level > volume) ?? 100);
            if (e.key === 'Home') set(1);
            if (e.key === 'End') set(100);
            if (['m', 'M', 'Escape'].includes(e.key)) stop();
            if (['Enter', ' '].includes(e.key)) set(volume);
          }} />
        </div>
        <span className={s.volumeNumber} aria-hidden="true">{outside ? 'HOLD' : playing ? `${volume}%` : 'OFF'}</span>
        <span id={helpId} className={s.volumeHelp}>Click a bar or drag to adjust. Hold beyond the red end to stop. Keyboard: arrows adjust; M stops.</span>
      </div>
      <a className={s.musicCredit} href="https://uthoriley.com/?track=28" target="_blank" rel="noreferrer" aria-label="Download Our Future by Utho Riley" title="Our Future · Utho Riley" data-soundtrack-download><Download size={13} aria-hidden="true" /></a>
    </div>
  </>;
}
