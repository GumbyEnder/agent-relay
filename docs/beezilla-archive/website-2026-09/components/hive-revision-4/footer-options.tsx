import Image from 'next/image';
import imageOptions from './footer-images.json';
import s from './footer-options.module.css';
export const FOOTER_OPTIONS=[
 {id:'coin-divot',code:'Footer · Current',name:'Coin fade · black divot'},
 ...imageOptions.map(x=>({id:x.id,code:x.code,name:'Original image'})),
 ...['A','B','C','D','E','G'].map(c=>({id:'legacy-'+c,code:`R2/R3 · 8${c==='B'?'B/F':c}`,name:'Original circuit footer'})),
 {id:'r4-simple',code:'R4 · 9E',name:'Simple yellow title'},
 {id:'r4-card',code:'R4 · 9E.2',name:'Chamfered dark card'},
 {id:'r4-compact',code:'R4 · Compact',name:'Compact dark card'},
 {id:'trim-dark',code:'R5 · Dark trim',name:'Flipped Hive trim · black row'},
 {id:'trim-light',code:'R5 · Light trim',name:'Flipped Hive trim · white row'},
 {id:'white-bridge',code:'R5 · White bridge',name:'Previous selected footer'},
];
export const readFooter=(search:string)=>FOOTER_OPTIONS.find(x=>x.id===new URLSearchParams(search).get('footerOption'))?.id??'coin-divot';
function Values(){return <p className={s.values}><span><Image unoptimized src="/brand/github-mark.svg" alt="GitHub" width={20} height={20}/>Open source</span><span aria-hidden="true">·</span>Local<span aria-hidden="true">·</span>Collective empowerment</p>}
function Message(){return <strong><span>Say no to data theft.</span><br/>Power to the people.</strong>}
function Brush(){return <svg className={s.brush} viewBox="0 0 1200 220" aria-hidden="true"><g fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M0 42h132l30 51.962h152l30 51.962h124m-468-78h100l30 51.962h154M1200 174h-132l-30-51.962H886l-30-51.962H708M0 178h242l30-51.962h94M1200 32h-196l-30 51.962H820"/><circle cx="468" cy="145.924" r="4"/><circle cx="708" cy="70.076" r="4"/></g></svg>}
function Trim(){return <svg className={s.trim} viewBox="0 0 1672 82" preserveAspectRatio="none" aria-hidden="true"><image href="/brand/hive-revision-4-network/7A.3.png" width="1672" height="941" transform="translate(0 942) scale(1 -1)"/><rect x="465" y="14" width="760" height="55" fill="#000"/><rect x="1510" y="0" width="162" height="35" fill="#fff"/></svg>}
export function ReviewFooter({option}:{option:string}){
 const im=imageOptions.find(x=>x.id===option),legacy=option.startsWith('legacy-'),trim=option.startsWith('trim-');
 return <footer id="revision-fold-9" data-revision-fold="9" data-footer-option={option} className={s.footer}>
  {option==='coin-divot'?<><div className={s.coinFade} aria-hidden="true"/><div className={s.notch}><Message/></div><Values/></>:
   im?<Image className={s.oldImage} unoptimized src={im.src} alt={`${im.code}, original footer artwork. Power to the people. Open source. Local. Connected.`} width={im.width} height={im.height}/>:
   legacy?<div className={s.legacy} data-edition={option.slice(-1)}><Brush/><div><strong>Power to the people</strong><p>Open source <b>·</b> Local <b>·</b> Connected</p></div></div>:
   option==='r4-simple'?<div className={`${s.legacy} ${s.simple}`}><Brush/><div><strong>Power to the people</strong><Values/></div></div>:
   option==='r4-card'||option==='r4-compact'?<div className={s.darkCard} data-compact={option==='r4-compact'||undefined}><Brush/><div className={s.card}><Message/><Values/></div></div>:
   trim?<div className={s.trimFooter} data-dark={option==='trim-dark'||undefined}><div className={s.trimBand}><Trim/><Message/></div><Values/></div>:
   <div className={s.whiteBridge}><div className={s.oldBand}><Message/></div><Values/></div>}
  <small className={s.code}>{FOOTER_OPTIONS.find(x=>x.id===option)?.code}</small>
 </footer>
}
