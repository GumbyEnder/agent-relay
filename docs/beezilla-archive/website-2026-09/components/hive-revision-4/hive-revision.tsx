'use client';

import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {CSSProperties,KeyboardEvent,ReactNode} from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {ChevronLeft,ChevronRight,Fingerprint,X,ZoomIn,ZoomOut} from 'lucide-react';
import {FOLDS} from './selection';
import {ARCHIVE_FOLDS, artworkOptions, artworkChange, selectedArtwork, stepArtwork, latestArtworkParameters} from './archive';
import { legacyBoardSource, LATEST_CHOICES, loadReviewChoices, readAssetEdition, readReviewBoard, REVIEW_PREVIEW, scrollToBoard, updateReviewUrl, useReviewSearch } from './review-state';
import type {Edition,HiveEdition,Fold} from './selection';
import {MODE_COPY} from './copy';
import {HIVE_COPY,HIVE_PANELS} from './hive-assets';
import s from './hive-revision.module.css';
import {SkillBenefits,HoneyArtwork,BENEFIT_LAYOUTS,readBenefitLayout,benefitImage} from './skill-benefits';
import {ReviewFooter,FOOTER_OPTIONS,readFooter} from './footer-options';
import {ReactionsMarketing} from '../reactions-marketing/reactions-marketing';

type ArtFold=Fold|'5'|'8';
type PreviewFold=ArtFold|'3';
type ReviewFold=PreviewFold|'benefits'|'9';
const selectable=(fold:ReviewFold|null):fold is Fold=>fold!==null&&FOLDS.includes(fold as Fold);
const NAMES:Record<ArtFold,string>={'4.1':'Secret recipe','4.2':'AI copy','5':'Protection','6':'Choose a mode','7':'The Hive','8':'Get paid for your skills'};
const REVIEW_NAMES:Record<ReviewFold,string>={...NAMES,'3':'Board','benefits':'Benefit from your skills','9':'Footer'};
const isArtworkFold=(fold:ReviewFold):fold is PreviewFold=>fold!=='9'&&fold!=='benefits';
const canBrowse=(_fold:ReviewFold)=>true;
function TechBrush(){return <svg className={s.brush} viewBox="0 0 1200 220" aria-hidden="true" preserveAspectRatio="xMidYMid slice"><g fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M0 42h132l30 51.962h152l30 51.962h124m-468-78h100l30 51.962h154M1200 174h-132l-30-51.962H886l-30-51.962H708"/><path d="M0 178h242l30-51.962h94M1200 32h-196l-30 51.962H820" opacity=".5"/><circle cx="468" cy="145.924" r="4"/><circle cx="708" cy="70.076" r="4"/><circle cx="366" cy="126.038" r="3"/><circle cx="820" cy="83.962" r="3"/></g><g fill="currentColor" opacity=".65"><path d="M34 16h32l10 17.32H44zm42 0h8l10 17.32h-8zm18 0h8l10 17.32h-8zm18 0h32l10 17.32h-32z"/></g></svg>;}

function HiveDoor({edition,children,generic=false,panelOverride}:{edition:HiveEdition,children:ReactNode,generic?:boolean,panelOverride?:{x:number;y:number;w:number;h:number}}){
  const root=useRef<HTMLElement>(null);
  const [progress,setProgress]=useState(0),[tappedEdition,setTappedEdition]=useState<HiveEdition|null>(null),[reduced,setReduced]=useState(false);
  const tapped=tappedEdition===edition;
  const extendedHold=edition==='A'&&!reduced&&!generic;
  const grantAt=extendedHold ? .06 : .16;
  const openAt=extendedHold ? .88 : .8;
  useEffect(()=>setTappedEdition(null),[edition]);
  useEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const change=()=>setReduced(media.matches);change();media.addEventListener('change',change);
    let frame=0;
    const update=()=>{frame=0;const el=root.current;if(!el)return;const b=el.getBoundingClientRect();const next=Math.min(1,Math.max(0,-b.top/Math.max(1,b.height-innerHeight)));setProgress(next);if(b.top>=innerHeight)setTappedEdition(null);};
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};schedule();
    addEventListener('scroll',schedule,{passive:true});addEventListener('resize',schedule);
    return()=>{cancelAnimationFrame(frame);removeEventListener('scroll',schedule);removeEventListener('resize',schedule);media.removeEventListener('change',change);};
  },[edition,reduced]);
  useEffect(()=>{if(!tapped||reduced||extendedHold)return;const timer=setTimeout(()=>{
    const el=root.current;if(el)scrollTo({top:scrollY+el.getBoundingClientRect().top+el.offsetHeight-innerHeight,behavior:'smooth'});
  },850);return()=>clearTimeout(timer);},[tapped,reduced,extendedHold,edition]);
  const grantPermission=()=>{
    setTappedEdition(edition);
    const el=root.current;
    if(!extendedHold||!el)return;
    // Enter the reading hold; further native scrolling releases the section.
    const start=scrollY+el.getBoundingClientRect().top;
    const grant=start+Math.max(0,el.offsetHeight-innerHeight)*grantAt;
    if(scrollY<grant)scrollTo({top:grant,behavior:'smooth'});
  };
  const phase=reduced?(tapped||progress>=grantAt?'yellow':'blue'):progress>=openAt?'open':tapped||progress>=grantAt?'yellow':'blue';
  const imageVisible=phase!=='blue'&&(!generic||(reduced?progress>=.4||tapped:phase==='open'));
  const panel=panelOverride??HIVE_PANELS[edition];
  const style={'--door-x':`${panel.x}%`,'--door-y':`${panel.y}%`,'--door-w':`${panel.w}cqw`,'--door-h':`${panel.h*941/1672}cqw`} as CSSProperties;
  return <section id="revision-fold-7" ref={root} data-revision-fold="7" data-connection-reveal data-edition={generic?'archive':edition} data-generic={generic||undefined} data-phase={phase} data-reduced={reduced||undefined} aria-label="Connect to The Hive" className={s.reveal}>
    <div className={s.revealStage}>
      <div className={s.connectBackground} data-hidden={imageVisible||undefined}><TechBrush/><p>Each BeeZilla instance can connect<br/>with all others in one tap.</p></div>
      <div className={s.doorStageFrame}>
        <div className={s.doorScene} style={style} data-door-scene>
          <div className={s.hiveImage} data-visible={imageVisible||undefined} inert={!imageVisible} aria-hidden={!imageVisible}>{children}</div>
          <button className={s.fingerprint} data-phase={phase} data-door-fingerprint hidden={generic&&imageVisible} onClick={grantPermission} disabled={phase==='open'} aria-label="Tap to preview permission granted and reveal The Hive">
            <Fingerprint strokeWidth={1.25}/><span className={s.scanLine}/>
          </button>
          <span className={s.permission} hidden={generic&&imageVisible} data-phase={phase} aria-live="polite">{phase==='blue'?'Scroll to grant permission.':phase==='yellow'?'Permission granted':''}</span>
        </div>
      </div>
    </div>
  </section>;
}
// The 28px horizontal / 48.497px vertical steps are 60° at every viewport.
// Bridges occupy their own space. Only the shallow protection corner shoulders
// touch the existing image, leaving its central character and antennae clear.
function FoldBridge({name,reverse=false}:{name:string;reverse?:boolean}){return <svg className={s.foldBridge} data-fold-bridge={name} data-reverse={reverse||undefined} viewBox="0 0 1672 64" aria-hidden="true" focusable="false">
  <path fill="#000" d="M0 56H132L160 7.503H1512L1540 56H1672V64H0Z"/>
  <g fill="none" stroke="#ffc400" strokeWidth="1.6"><path d="M0 61H135L163 12.503H310M1672 61H1537L1509 12.503H1362"/><circle cx="310" cy="12.503" r="3.5"/><circle cx="1362" cy="12.503" r="3.5"/></g>
</svg>;}
function ProtectionEntry(){return <svg className={s.protectionEntry} data-fold-edge="protection" viewBox="0 0 1672 88" aria-hidden="true" focusable="false">
  <path fill="#000" d="M0 0H1672V24H0ZM0 24H160L128 79.426H0ZM1672 24H1512L1544 79.426H1672Z"/>
  <g fill="none" stroke="#ffc400" strokeWidth="1.6"><path d="M0 64H119L151 8.574H306M1672 64H1553L1521 8.574H1366"/><circle cx="306" cy="8.574" r="4"/><circle cx="1366" cy="8.574" r="4"/><path d="M26 56H92L104 35.215M1646 56H1580L1568 35.215" opacity=".5"/></g>
  <path fill="#ffc400" d="M72 64l4-6.928h8l4 6.928-4 6.928h-8ZM1584 64l4-6.928h8l4 6.928-4 6.928h-8Z"/>
</svg>;}
function Footer(){return <footer data-footer-option="white-bridge" id="revision-fold-9" className={s.footer} data-revision-fold="9">
    <FoldBridge name="footer-entry"/>
    <div className={s.footerBand}>
      <strong><span>Say no to data theft.</span> Power to the people.</strong>
    </div>
    <FoldBridge name="footer-exit" reverse/>
    <p><span className={s.openSource}><Image unoptimized src="/brand/github-mark.svg" width={20} height={20} alt="GitHub"/>Open source</span><span className={s.separator}>·</span>Local<span className={s.separator}>·</span>Collective empowerment</p>
    <span className={s.foldCode}>R5 · 9</span>
  </footer>;}


export function HiveRevision4(){
  const search=useReviewSearch();
  const assetEdition=readAssetEdition(search??'');
  const benefitLayout=readBenefitLayout(search??'');
  const footerOption=readFooter(search??'');
  const footerScroll=useRef<number|null>(null);
  useLayoutEffect(()=>{if(footerScroll.current===null)return;const el=document.getElementById('revision-fold-9');if(el)scrollBy({top:el.getBoundingClientRect().top-footerScroll.current,behavior:'instant'});footerScroll.current=null;},[footerOption]);
  const layoutScroll=useRef<number|null>(null);
  useLayoutEffect(()=>{if(layoutScroll.current===null)return;const el=document.getElementById('revision-fold-benefits');if(el)scrollBy({top:el.getBoundingClientRect().top-layoutScroll.current,behavior:'instant'});layoutScroll.current=null;},[benefitLayout]);
  const board=readReviewBoard(search??'').selection;
  const [expanded,setExpanded]=useState(false),[visible,setVisible]=useState(false);
  const [active,setActive]=useState<ReviewFold>('4.1');
  const [preview,setPreview]=useState<PreviewFold|'benefits'|null>(null),[zoom,setZoom]=useState(false),[copied,setCopied]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLElement|null>(null);
  const navigationIntent=useRef<{fold:ReviewFold,y:number}|null>(null);

  const choices=search===null?LATEST_CHOICES:loadReviewChoices(search);

  useEffect(()=>{
    let frame=0;
    const update=()=>{
      frame=0;
      const all=document.querySelectorAll<HTMLElement>('[data-board-variations], [data-hive-revision="4"] [data-revision-fold]');
      let best=-Infinity,fold:ReviewFold='4.1',any=false;
      all.forEach(el=>{
        const isBoard=el.hasAttribute('data-board-variations');
        if(isBoard&&el.closest<HTMLElement>('#website-reveal')?.dataset.revealed!=='true')return;
        const b=el.getBoundingClientRect();
        const shown=Math.max(0,Math.min(b.bottom,innerHeight)-Math.max(b.top,0));
        if(!shown||b.width===0)return;
        any=true;
        const ratio=shown/Math.max(1,Math.min(innerHeight,b.height));
        const center=(Math.max(0,b.top)+Math.min(innerHeight,b.bottom))/2;
        const score=ratio-Math.abs(center-innerHeight/2)/Math.max(1,innerHeight*10)-(el.dataset.revisionFold==='9'?.08:0);
        if(score>best){best=score;fold=isBoard?'3':el.dataset.revisionFold as ReviewFold;}
      });
      if(any&&scrollY+innerHeight>=document.documentElement.scrollHeight-2)fold='9';
      const intent=navigationIntent.current;
      if(intent)fold=intent.fold;
      setActive(fold);setVisible(any);
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};
    const observer=new MutationObserver(schedule);
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-revealed','data-board-variations']});
    const resumeAutomatic=()=>{navigationIntent.current=null;schedule();};
    const pointerNavigation=(event:PointerEvent)=>{if(!(event.target instanceof Element)||!event.target.closest('[data-shared-image-picker],dialog'))resumeAutomatic();};
    const scrollKey=(event:globalThis.KeyboardEvent)=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key))resumeAutomatic();};
    schedule();addEventListener('scroll',schedule,{passive:true});addEventListener('resize',resumeAutomatic);
    addEventListener('wheel',resumeAutomatic,{passive:true});addEventListener('touchmove',resumeAutomatic,{passive:true});addEventListener('keydown',scrollKey);addEventListener('pointerdown',pointerNavigation);
    return()=>{cancelAnimationFrame(frame);observer.disconnect();removeEventListener('scroll',schedule);removeEventListener('resize',resumeAutomatic);removeEventListener('wheel',resumeAutomatic);removeEventListener('touchmove',resumeAutomatic);removeEventListener('keydown',scrollKey);removeEventListener('pointerdown',pointerNavigation);};
  },[]);

  useEffect(()=>{
    const open=(event:Event)=>{
      const detail=(event as CustomEvent<{fold:PreviewFold,opener:HTMLElement}>).detail;
      if(!detail||!['3','4.1','4.2','5','6','7','8'].includes(detail.fold))return;
      opener.current=detail.opener;setZoom(false);setPreview(detail.fold);
    };
    addEventListener(REVIEW_PREVIEW,open);
    return()=>removeEventListener(REVIEW_PREVIEW,open);
  },[]);

  useEffect(()=>{
    if(!preview){if(dialog.current?.open)dialog.current.close();return;}
    const previous=document.body.style.overflow;
    dialog.current?.showModal();document.body.style.overflow='hidden';
    return()=>{document.body.style.overflow=previous;opener.current?.focus({preventScroll:true});navigationIntent.current={fold:preview,y:scrollY};setActive(preview);};
  },[preview]);

  const legacySource=(fold:PreviewFold)=>{
    if(fold==='3')return legacyBoardSource(search??'');
    if((fold==='4.1'||fold==='4.2')&&assetEdition==='5')return `/brand/revision-5-feedback/${fold}${choices[fold]}.png`;
    if(fold==='7'&&choices['7']==='A')return '/brand/hive-revision-4-network/7A.4.png';
    if((fold==='4.1'||fold==='4.2')&&choices[fold]==='F')return `/brand/hive-revision-4-corrections/${fold}F.3.png`;
    if((fold==='4.1'||fold==='4.2')&&choices[fold]==='A')return `/brand/hive-revision-4-refinement/${fold}A-light.png`;
    if(fold==='6'&&choices['6']==='A')return '/brand/hive-revision-4-selection/6A.2.png';
    if(fold==='8')return '/brand/options/7H.webp';
    return `/brand/hive-revision-4/${fold}${fold==='5'?'A':choices[fold]}.png`;
  };
  const artwork=(fold:PreviewFold)=>selectedArtwork(search??'',fold,legacySource(fold));
  const imageSrc=(fold:PreviewFold)=>artwork(fold).src;
  const setArtwork=(fold:PreviewFold,id:string)=>{setCopied(false);updateReviewUrl(artworkChange(search??'',fold,id));};
  const setBenefitLayout=(value:string)=>{layoutScroll.current=document.getElementById('revision-fold-benefits')?.getBoundingClientRect().top??null;setCopied(false);updateReviewUrl({benefitLayout:value});};
  const setFooterOption=(value:string)=>{footerScroll.current=document.getElementById('revision-fold-9')?.getBoundingClientRect().top??null;setCopied(false);updateReviewUrl({footerOption:value});};
  const browse=(fold:ReviewFold,step:-1|1)=>{if(fold==='9'){const index=FOOTER_OPTIONS.findIndex(item=>item.id===footerOption);setFooterOption(FOOTER_OPTIONS[(index+step+FOOTER_OPTIONS.length)%FOOTER_OPTIONS.length].id);}else if(fold==='benefits'){const index=BENEFIT_LAYOUTS.findIndex(item=>item.id===benefitLayout);setBenefitLayout(BENEFIT_LAYOUTS[(index+step+BENEFIT_LAYOUTS.length)%BENEFIT_LAYOUTS.length].id);}else if(isArtworkFold(fold)){setCopied(false);updateReviewUrl(stepArtwork(search??'',fold,artwork(fold),step));}};
  const combined=artwork('4.1').kind==='combined';
  const hiveArtwork=artwork('7');
  const hiveEdition=(hiveArtwork.id.match(/^r4-7([a-q])/i)?.[1].toUpperCase()??'A') as HiveEdition;
  const hiveGeneric=hiveArtwork.id.startsWith('r1-');
  const originalHivePanel=hiveArtwork.id==='r4-7a'?{x:49.9701,y:58.5016,w:9.8086,h:21.0414}:undefined;
  const imageCode=(fold:ReviewFold)=>fold==='9'?FOOTER_OPTIONS.find(x=>x.id===footerOption)!.code:fold==='benefits'?BENEFIT_LAYOUTS.find(item=>item.id===benefitLayout)!.code:artwork(fold).code;
  const imageAlt=(fold:PreviewFold)=>fold==='3'?'Watch the work move on the BeeZilla task board.':fold==='4.1'?"Building your secret recipe takes a lifetime. Two girls selling Mom's secret recipe for one dollar.":fold==='4.2'?"AI takes seconds to copy it. A robot sells the copied secret recipe for five cents.":fold==='5'?'BeeZilla puts you in control of your expertise.':fold==='6'?MODE_COPY[choices['6'] as Edition]:fold==='7'?HIVE_COPY[choices['7']]:'Honey money. Honey: earn by helping. Spend to get help. All trade in The Hive happens seamlessly using Honey. When you want to turn Honey into money simply have Bee sell it. Coming soon.';
  const enlarge=(fold:PreviewFold|'benefits',button:HTMLElement)=>{opener.current=button;setZoom(false);setPreview(fold);};
  const art=(fold:ArtFold)=>{
    const item=artwork(fold),cutout=item.kind==='cutout';
    return <figure className={s.artFigure} data-artwork={item.id} data-kind={item.kind}><button type="button" className={`${s.imageSurface} ${cutout?s.nativeFrame:''}`} onClick={event=>enlarge(fold,event.currentTarget)} aria-label={`Enlarge ${NAMES[fold]}, ${imageCode(fold)}`}>
      {cutout&&<h2>{fold==='4.1'?<>Building your skills <strong>takes a lifetime.</strong></>:<>AI <strong>takes seconds</strong> to copy them.</>}</h2>}
      {item.kind==='current-honey'?<HoneyArtwork/>:<Image unoptimized className={s.art} src={item.src} width={item.width} height={item.height} alt={`${item.code}. ${fold==='7'&&!hiveGeneric?HIVE_COPY[hiveEdition]:item.title}`}/> }
    </button></figure>;
  };
  const scrollToFold=(fold:ReviewFold)=>{
    if(fold==='4.2'&&combined){setArtwork('4.2',artwork('4.2').id);requestAnimationFrame(()=>document.getElementById('revision-fold-4.2')?.scrollIntoView({behavior:'instant',block:'center'}));}
    else if(fold==='3')scrollToBoard();
    else document.getElementById(`revision-fold-${fold}`)?.scrollIntoView({behavior:'instant',block:fold==='7'?'start':'center'});
    // Short final folds can share the same clamped scroll position on a phone.
    // Honor the explicit destination until the next user navigation input.
    navigationIntent.current={fold,y:scrollY};
    setActive(fold);
  };
  const onRailKeyDown=(event:KeyboardEvent<HTMLButtonElement>)=>{
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
    if(!canBrowse(active))return;
    event.preventDefault();event.stopPropagation();browse(active,event.key==='ArrowRight'||event.key==='ArrowDown'?1:-1);
  };
  const reviewSummary=[...ARCHIVE_FOLDS.map(fold=>imageCode(fold)),imageCode('benefits'),imageCode('9')].join(' · ');
  const archiveSelect=(fold:PreviewFold)=><select aria-label={`${REVIEW_NAMES[fold]} option`} value={artwork(fold).id} onChange={event=>setArtwork(fold,event.target.value)}>{Array.from(new Set(artworkOptions(fold).map(item=>item.generation))).map(generation=><optgroup key={generation} label={generation}>{artworkOptions(fold).filter(item=>item.generation===generation).map(item=><option key={item.id} value={item.id}>{item.code}{item.kind==='combined'?' · paired scene':''}</option>)}</optgroup>)}</select>;

  return <div className={s.revision} data-hive-revision="4" data-asset-edition={assetEdition}>
    <div id="revision-fold-4">{(['4.1','4.2','5','6'] as const).filter(f=>!combined||f!=='4.2').map(f=><section key={f} id={`revision-fold-${f}`} data-revision-fold={f} aria-label={NAMES[f]} data-lemonade-frame={f==='4.1'||f==='4.2'?true:undefined} data-white-join={artwork(f).id==='r6-4.1d.2'?'bottom':['r6-4.2d.2','r8-4.2'].includes(artwork(f).id)?'top':undefined}>{f==='5'&&<ProtectionEntry/>}{f==='6'&&<FoldBridge name="protection-to-modes"/>}{art(f)}{(f==='4.2'||f==='4.1'&&combined)&&<p className={s.trainingCopy}>When you use normal AI, <strong>your skills and recipes</strong> get sucked into their tracking machine, <em>training your replacement.</em></p>}</section>)}</div>
    <FoldBridge name="modes-to-hive"/>
    <HiveDoor key={hiveArtwork.id} edition={hiveEdition} generic={hiveGeneric} panelOverride={originalHivePanel}>{art('7')}</HiveDoor>
    <SkillBenefits layout={benefitLayout} onEnlarge={button=>enlarge('benefits',button)}/>
    <section id="revision-fold-8" data-revision-fold="8" className={s.honey} aria-label="Get paid for your skills">{art('8')}</section>
    {footerOption==='white-bridge'?<Footer/>:<ReviewFooter option={footerOption}/>}

    <FoldBridge name="footer-to-reactions"/>
    <ReactionsMarketing/>
    <aside className={s.dock} hidden={!visible} aria-label="Shared image picker" data-shared-image-picker data-active-fold={active}>
      {expanded&&<div className={s.panel}><header>Image choices<button type="button" onClick={()=>setExpanded(false)} aria-label="Close choices"><X size={16}/></button></header>
        <p className={s.archiveHint}>All completed artwork, grouped by revision. Each fold keeps its own selection. All 32 mode images, including R1 5D, 5F and 5G, are available here.</p>
        <button type="button" className={s.copy} onClick={()=>updateReviewUrl({...latestArtworkParameters(),footerOption:'coin-divot'})}>Latest selections</button>
        <div className={s.row}><button type="button" onClick={()=>scrollToFold('benefits')}>Benefit from your skills</button><select aria-label="Benefit from your skills layout" value={benefitLayout} onChange={event=>setBenefitLayout(event.target.value)}>{BENEFIT_LAYOUTS.map(item=><option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></div>
        {ARCHIVE_FOLDS.map(f=><div className={s.row} key={f}><button type="button" onClick={()=>scrollToFold(f)}>{f} · {REVIEW_NAMES[f]}</button>{archiveSelect(f)}</div>)}
        <div className={s.row}><button type="button" onClick={()=>scrollToFold('9')}>9 · Footer</button><select aria-label="Footer option" value={footerOption} onChange={e=>setFooterOption(e.target.value)}>{FOOTER_OPTIONS.map(item=><option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></div>
        {combined&&<p className={s.archiveHint}>This historical comparison replaces both recipe scenes. Choose an AI option to return to separate scenes.</p>}
        {isArtworkFold(active)&&<button type="button" className={s.copy} onClick={event=>enlarge(active,event.currentTarget)} aria-label="Enlarge current image"><ZoomIn size={16}/> Enlarge {REVIEW_NAMES[active]}</button>}
        <button type="button" className={s.copy} onClick={async()=>{try{await navigator.clipboard.writeText(`${reviewSummary}\n${location.href}`);setCopied(true);}catch{setCopied(false);}}}>{copied?'Copied':reviewSummary}</button><Link href="?websiteVersion=7&hiveRevision=3#revision-fold-4">Previous revision</Link>
      </div>}
      <div className={s.rail}>
        {canBrowse(active)&&<button type="button" aria-label={`Previous ${REVIEW_NAMES[active]} option`} onKeyDown={onRailKeyDown} onClick={()=>browse(active,-1)}><ChevronLeft size={16}/></button>}
        <button type="button" className={s.choicesToggle} aria-label="Open shared image choices" onKeyDown={onRailKeyDown} aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}><span aria-live="polite">{imageCode(active)}</span></button>
        {canBrowse(active)&&<button type="button" aria-label={`Next ${REVIEW_NAMES[active]} option`} onKeyDown={onRailKeyDown} onClick={()=>browse(active,1)}><ChevronRight size={16}/></button>}
      </div>
    </aside>
    <dialog ref={dialog} aria-label="Selected concept image" className={s.preview} onCancel={()=>setPreview(null)} onClose={()=>setPreview(null)}>
      <div className={s.previewHeader}><span aria-live="polite">{preview?`${REVIEW_NAMES[preview]} · ${imageCode(preview)}`:''}</span>
        {preview&&preview!=='benefits'&&canBrowse(preview)&&<fieldset className={s.previewOptions} aria-label={`${REVIEW_NAMES[preview]} options`}><button type="button" className={s.previewOption} aria-label={`Previous ${REVIEW_NAMES[preview]} option in preview`} onClick={()=>browse(preview,-1)}><ChevronLeft size={18}/>Previous option</button><button type="button" className={s.previewOption} aria-label={`Next ${REVIEW_NAMES[preview]} option in preview`} onClick={()=>browse(preview,1)}>Next option<ChevronRight size={18}/></button></fieldset>}
        <button type="button" aria-label={zoom?'Fit image':'Zoom for detail'} onClick={()=>setZoom(value=>!value)}>{zoom?<ZoomOut/>:<ZoomIn/>}</button><button type="button" aria-label="Close image" onClick={()=>setPreview(null)}><X/></button>
      </div>
      <section className={s.previewViewport} tabIndex={0} data-zoom={zoom||undefined} aria-label="Image viewport; scroll to pan when zoomed">{preview&&(preview==='benefits'?<Image unoptimized width={1672} height={941} src={benefitImage(benefitLayout)} alt="Congratulations, you just mastered a new skill. Four choices: keep it private, trade for Honey, sell access or share freely."/>:artwork(preview).kind==='current-honey'?<HoneyArtwork zoom={zoom}/>:<Image unoptimized width={1672} height={941} src={imageSrc(preview)} alt={imageAlt(preview)}/>)}</section>
    </dialog>
  </div>;
}
