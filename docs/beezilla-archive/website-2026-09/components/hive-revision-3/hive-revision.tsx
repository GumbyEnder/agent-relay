'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Image from 'next/image';
// Full navigation resets the legacy gallery controllers when switching revisions.
/* eslint-disable @next/next/no-html-link-for-pages */
import { ChevronLeft, ChevronRight, Fingerprint, X, ZoomIn, ZoomOut } from 'lucide-react';
import { adjacent, choicesSearch, EDITIONS, FOLDS, readChoices, STORAGE, summary, uniform, DEFAULT_CHOICES } from './selection';
import type { Choices, Edition, Fold } from './selection';
import s from './hive-revision.module.css';
import { MODE_COPY } from './copy';

const NAMES = {4:'Expertise',5:'Protection',6:'Choose a mode',8:'Footer'};
const clamp = (n:number) => Math.min(1,Math.max(0,n));

function TechBrush({variant='A'}:{variant?:Edition}) {
  return <svg className={s.brush} viewBox="0 0 1200 220" aria-hidden="true" data-brush={variant} preserveAspectRatio="xMidYMid slice">
    <g fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M0 42h132l30 51.962h152l30 51.962h124m-468-78h100l30 51.962h154M1200 174h-132l-30-51.962H886l-30-51.962H708"/>
      <path d="M0 178h242l30-51.962h94M1200 32h-196l-30 51.962H820" opacity=".5"/>
      <circle cx="468" cy="145.924" r="4"/><circle cx="708" cy="70.076" r="4"/>
      <circle cx="366" cy="126.038" r="3"/><circle cx="820" cy="83.962" r="3"/>
    </g>
    <g fill="currentColor" opacity=".65"><path d="M34 16h32l10 17.32H44zm42 0h8l10 17.32h-8zm18 0h8l10 17.32h-8zm18 0h32l10 17.32h-32z"/></g>
  </svg>;
}

function Comparison() {
  return <section id="revision-fold-4" className={s.comparison} data-revision-fold="4" aria-label="Building your secret recipe takes a lifetime. AI takes seconds to copy them.">
    <figure className={s.human}>
      <figcaption>Building your secret recipe<br/><strong>takes a lifetime.</strong></figcaption>
      <Image unoptimized src="/brand/hive-revision-2/lemonade-human-original.png" alt="Two girls selling lemonade using Mom's Special Formula, with Mom's circled in red, priced at one dollar." width="1672" height="941"/>
      <span className={s.foldCode}>R3 · 4.1</span>
    </figure>
    <figure className={s.robot}>
      <Image unoptimized src="/brand/hive-revision-2/lemonade-ai-original.png" alt="A robot selling the copied formula for fifty cents; Mom's is crossed out and replaced by AI's." width="1672" height="941"/>
      <figcaption>AI <strong>takes seconds</strong> to <strong>copy</strong> them.</figcaption>
      <span className={s.foldCode}>R3 · 4.2</span>
    </figure>
  </section>;
}

function ConnectionReveal({children}:{children:ReactNode}) {
  const root = useRef<HTMLElement>(null);
  const [progress,setProgress] = useState(0);
  const [clicked,setClicked] = useState(false);
  const [reduced,setReduced] = useState(false);
  useEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const change=()=>setReduced(media.matches); change();media.addEventListener('change',change);
    let frame=0;
    const update=()=>{frame=0;const el=root.current;if(!el)return;const b=el.getBoundingClientRect();const next=clamp(-b.top/Math.max(1,b.height-innerHeight));setProgress(next);if(next===0)setClicked(false);};
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};schedule();
    addEventListener('scroll',schedule,{passive:true});addEventListener('resize',schedule);
    return()=>{cancelAnimationFrame(frame);removeEventListener('scroll',schedule);removeEventListener('resize',schedule);media.removeEventListener('change',change);};
  },[]);
  useEffect(()=>{if(!clicked)return;const timer=setTimeout(()=>{
    const el=root.current;if(!el)return;
    if(reduced){setProgress(1);el.querySelector<HTMLElement>('[data-mode-art]')?.scrollIntoView({behavior:'instant',block:'start'});return;}
    scrollTo({top:scrollY+el.getBoundingClientRect().top+el.offsetHeight-innerHeight,behavior:'smooth'});
  },reduced?0:850);return()=>clearTimeout(timer);},[clicked,reduced]);
  const phase = progress>=.8 ? 'open' : (clicked||progress>=.16) ? 'yellow' : 'blue';
  const imageVisible=reduced||phase!=='blue';
  return <section id="revision-fold-6" ref={root} className={s.reveal} data-phase={phase} data-reduced={reduced||undefined} data-revision-fold="6" aria-label="Connect and choose a mode">
    <div className={s.revealStage}>
      <div className={s.modeImage} data-mode-art data-visible={imageVisible||undefined} inert={!imageVisible} aria-hidden={!imageVisible}>{children}</div>
      <div className={s.connectBackground} data-hidden={imageVisible||undefined}><TechBrush/><p>Each BeeZilla instance can connect<br/>with all others in one tap.</p></div>
      <button className={s.fingerprint} data-phase={phase} onClick={()=>setClicked(true)} aria-label="Connect to reveal Choose a mode" disabled={phase==='open'} tabIndex={phase==='open'?-1:0} aria-hidden={phase==='open'}><Fingerprint strokeWidth={1.25}/><span className={s.scanLine}/></button>
    </div>
  </section>;
}

function Footer({edition}:{edition:Edition}) {
  return <footer id="revision-fold-8" className={s.footer} data-edition={edition} data-revision-fold="8"><TechBrush variant={edition}/><div><strong>Power to the people</strong><p>Open source <span>·</span> Local <span>·</span> Connected</p></div><span className={s.foldCode}>R3 · 8{edition}</span></footer>;
}

export function HiveRevision3() {
  const [choices,setChoices]=useState<Choices>(()=>({...DEFAULT_CHOICES}));
  const [ready,setReady]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const [visible,setVisible]=useState(false);
  const [active,setActive]=useState<Fold|4|5|7>(4);
  const [preview,setPreview]=useState<5|6|7|null>(null);
  const [zoom,setZoom]=useState(false);
  const [copied,setCopied]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const restore=()=>{let saved=null;try{saved=JSON.parse(localStorage.getItem(STORAGE)||'null');}catch{}setChoices(readChoices(location.search,saved));setReady(true);};restore();addEventListener('popstate',restore);return()=>removeEventListener('popstate',restore);
  },[]);
  useEffect(()=>{if(!ready)return;try{localStorage.setItem(STORAGE,JSON.stringify(choices));}catch{}const url=new URL(location.href);url.search=choicesSearch(url.search,choices);history.replaceState(history.state,'',url);},[choices,ready]);
  useEffect(()=>{
    let frame=0;const update=()=>{frame=0;const all=root.current?.querySelectorAll<HTMLElement>('[data-revision-fold]');if(!all)return;let best=0;let fold:Fold|4|5|7=4;let any=false;
      all.forEach(el=>{const b=el.getBoundingClientRect();const score=Math.max(0,Math.min(b.bottom,innerHeight)-Math.max(b.top,0))/Math.min(innerHeight,b.height);any ||= score>0;if(score>=best){best=score;const n=Number(el.dataset.revisionFold);fold=n as Fold|4|5|7;}});
      if(scrollY+innerHeight>=document.documentElement.scrollHeight-2)fold=8;setActive(fold);setVisible(any);};
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};schedule();addEventListener('scroll',schedule,{passive:true});addEventListener('resize',schedule);return()=>{cancelAnimationFrame(frame);removeEventListener('scroll',schedule);removeEventListener('resize',schedule);};
  },[]);
  useEffect(()=>{if(!preview){if(dialog.current?.open)dialog.current.close();return;}dialog.current?.showModal();const opener=document.activeElement as HTMLElement|null;const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=previous;opener?.focus();};},[preview]);
  const setFold=(fold:Fold,edition:Edition)=>{setChoices(old=>({...old,[fold]:edition}));setCopied(false);};
  const imageSrc=(fold:5|6|7)=>fold===7?'/brand/options/7H.webp':fold===5?'/brand/hive-revision-3/5H.png':`/brand/hive-revision-3/6${choices[6]}.png`;
  const imageCode=(fold:5|6|7)=>fold===7?'7H':fold===5?'R3 · 5H':`R3 · 6${choices[6]}`;
  const imageAlt=(fold:5|6|7)=>fold===5?'BeeZilla puts you in control of your expertise.':fold===6?MODE_COPY[choices[6]]:'Honey money. Honey: earn by helping. Spend to get help. All trade in The Hive happens seamlessly using Honey. When you want to turn Honey into money simply have Bee sell it. Coming soon.';
  const art=(fold:5|6|7)=> <figure className={s.artFigure}><Image unoptimized loading="eager" className={s.art} src={imageSrc(fold)} width="1672" height="941" alt={imageAlt(fold)}/><button className={s.imageControl} onClick={()=>{setZoom(false);setPreview(fold);}} aria-label={`Enlarge ${fold===7?'Honey money':NAMES[fold]}, ${fold===7?'7H':imageCode(fold)}`}>{imageCode(fold)}</button></figure>;
  return <div ref={root} className={s.revision} data-hive-revision="3">
    <Comparison/>
    <section id="revision-fold-5" data-revision-fold="5" aria-label="Stay in control of your expertise">{art(5)}</section>
    <ConnectionReveal>{art(6)}</ConnectionReveal>
    <section id="revision-fold-7" data-revision-fold="7" aria-label="Honey money">{art(7)}</section>
    <Footer edition={choices[8]}/>
    <aside className={s.dock} hidden={!visible} aria-label="Revision 3 seven editions">
      {expanded&&<div className={s.panel}><header>Seven complete versions<button onClick={()=>setExpanded(false)} aria-label="Close choices"><X size={16}/></button></header><label className={s.row}>Whole version<select aria-label="Complete version" value={FOLDS.every(f=>choices[f]===choices[6])?choices[6]:''} onChange={e=>{setChoices(uniform(e.target.value as Edition));setCopied(false);}}><option value="" disabled>Mix</option>{EDITIONS.map(e=><option key={e}>{e}</option>)}</select></label><div className={s.row}><button onClick={()=>document.getElementById('revision-fold-4')?.scrollIntoView({behavior:'instant'})}>4 · Expertise</button><span>Shared sequence</span></div><div className={s.row}><button onClick={()=>document.getElementById('revision-fold-5')?.scrollIntoView({behavior:'instant'})}>5 · Protection</button><span>H · retained</span></div>{FOLDS.map(f=><div className={s.row} key={f}><button onClick={()=>document.getElementById(`revision-fold-${f}`)?.scrollIntoView({behavior:'instant'})}>{f} · {NAMES[f]}</button><select aria-label={`${NAMES[f]} option`} value={choices[f]} onChange={e=>setFold(f,e.target.value as Edition)}>{EDITIONS.map(e=><option key={e}>{e}</option>)}</select></div>)}<div className={s.row}><span>7 · Honey money</span><span>H · retained</span></div><button className={s.copy} onClick={async()=>{try{await navigator.clipboard.writeText(`${summary(choices)}\n${location.href}`);setCopied(true);}catch{setCopied(false);}}}>{copied?'Copied':summary(choices)}</button><a href="?websiteVersion=7&hiveRevision=2#revision-fold-4">Previous revision</a></div>}
      <div className={s.rail}><button aria-label="Previous complete version" onClick={()=>setChoices(uniform(adjacent(choices[6],-1)))}><ChevronLeft size={14}/></button><button aria-label="Open revision 3 choices" aria-expanded={expanded} onClick={()=>setExpanded(x=>!x)}>R3 · {active}{active===4?'':active===5||active===7?'H':choices[active]}</button><button aria-label="Next complete version" onClick={()=>setChoices(uniform(adjacent(choices[6],1)))}><ChevronRight size={14}/></button></div>
    </aside>
    <dialog ref={dialog} aria-label="Selected concept image" className={s.preview} onCancel={()=>setPreview(null)} onClose={()=>setPreview(null)}><div className={s.previewHeader}><span>{preview?imageCode(preview):''}</span><button aria-label={zoom?'Fit image':'Zoom for detail'} onClick={()=>setZoom(x=>!x)}>{zoom?<ZoomOut/>:<ZoomIn/>}</button><button aria-label="Close image" onClick={()=>setPreview(null)}><X/></button></div><div className={s.previewViewport} data-zoom={zoom||undefined}>{preview&&<Image unoptimized width={1672} height={941} src={imageSrc(preview)} alt={imageAlt(preview)}/>}</div></dialog>
  </div>;
}
