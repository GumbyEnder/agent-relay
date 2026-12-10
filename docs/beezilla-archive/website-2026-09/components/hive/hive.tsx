'use client';

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Fingerprint } from 'lucide-react';
import { HiveGallery } from '@/components/hive-gallery/hive-gallery';
import { HiveRevision4 } from '@/components/hive-revision-4/hive-revision';
import { HiveRevision3 } from '@/components/hive-revision-3/hive-revision';
import { HiveRevision } from '@/components/hive-revision/hive-revision';
import s from './hive.module.css';
import {isCurrentHiveRevision} from '../board-variations/selection';

const clamp = (n: number) => Math.max(0, Math.min(1, n));

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(media.matches);
    change(); media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return reduced;
}

function Circuit() {
  return <svg className={s.circuit} viewBox="0 0 1200 300" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="currentColor"><path d="M0 60h100l40 40h150l35 35h160m-485-58h92l42 42h125M1200 240h-120l-40-40H900l-35-35H690"/><path d="M0 165h100l25-25h150M1200 105h-140l-28 28H940" opacity=".5"/><circle cx="485" cy="135" r="4"/><circle cx="690" cy="165" r="4"/></g></svg>;
}

export function HiveReveal({children}: {children:ReactNode}) {
  const section = useRef<HTMLElement>(null);
  const connected = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState(0);
  const reduced = useReducedMotion();
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const element = section.current;
      if (!element) return;
      const bounds = element.getBoundingClientRect();
      setProgress(clamp(-bounds.top / Math.max(1, bounds.height - innerHeight)));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    schedule(); addEventListener('scroll', schedule, {passive:true}); addEventListener('resize', schedule);
    return () => { removeEventListener('scroll', schedule); removeEventListener('resize', schedule); cancelAnimationFrame(frame); };
  }, []);
  const reveal = reduced ? 1 : clamp((progress - .08) / .32);
  const whiteActive = reduced || reveal >= .45;
  const connect = () => {
    if (reduced) { connected.current?.scrollIntoView({behavior:'instant'}); return; }
    const el = section.current;
    if (!el) return;
    scrollTo({top:scrollY + el.getBoundingClientRect().top + el.offsetHeight - innerHeight, behavior:reduced ? 'instant' : 'smooth'});
  };
  return <section id="the-hive" ref={section} className={s.hiveReveal} data-hive-reveal data-phase={reveal === 0 ? 'scan' : reveal === 1 ? 'connected' : 'reveal'} data-reduced={reduced || undefined} style={{'--reveal':reveal} as CSSProperties} aria-label="Connect to The Hive">
    <div className={s.hiveStage}>
      <div className={s.hiveBlack} inert={!reduced && whiteActive} aria-hidden={!reduced && whiteActive}>
        <Circuit />
        <p className={s.connectSentence}>Each BeeZilla instance can connect<br />with all others in one click.</p>
        <button className={s.fingerButton} type="button" onClick={connect} aria-label="Tap to connect">
          <span className={s.connectionMark}><Fingerprint strokeWidth={1.25} /><span className={s.scanLine}/></span>
          <span className={s.tapLabel}>tap to connect</span>
        </button>
      </div>
      <div ref={connected} className={s.hiveWhite} aria-hidden={!whiteActive} inert={!whiteActive}>{children}</div>
    </div>
  </section>;
}

export function HiveContinuation() {
  const [legacy,setLegacy] = useState(false);
  const [revision3,setRevision3] = useState(false);
  const [revision4,setRevision4] = useState(true);
  useEffect(()=>{
    const read=()=>{const revision=new URLSearchParams(location.search).get('hiveRevision');setLegacy(revision==='1');setRevision3(revision==='3');setRevision4(isCurrentHiveRevision(revision));};
    read();addEventListener('popstate',read);return()=>removeEventListener('popstate',read);
  },[]);
  if (revision4) return <HiveRevision4 />;
  if (revision3) return <HiveRevision3 />;
  if (!legacy) return <HiveRevision />;
  return <div className={s.continuation} data-hive-continuation>
    <HiveGallery wrapSection6={(image) => <HiveReveal>{image}</HiveReveal>} />
  </div>;
}
