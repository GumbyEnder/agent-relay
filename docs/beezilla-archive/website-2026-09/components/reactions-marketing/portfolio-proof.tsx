'use client';

import {useEffect,useRef,useState} from 'react';
import Image from 'next/image';
import {Check,X,ZoomIn,ZoomOut} from 'lucide-react';
import s from './portfolio-proof.module.css';
import {TechBrushes} from './tech-brushes';

const PROOFS=[
 {id:'A',title:'Discord growth trajectory',label:'Discord growth trajectory',src:'/brand/portfolio-evidence/discord-growth-trajectory.png',width:497,height:375,alt:'Archived Discord membership chart rising steeply in early October. The tooltip shows 26,000 members on October 8, 2025.',caption:'An earlier growth snapshot. The visible tooltip records 26,000 members on 8 October 2025.'},
 {id:'B',title:'2.03M combined subreddit memberships',label:'Subreddit sizes',src:'',width:0,height:0,alt:'',caption:'2,031,748 combined memberships in the portfolio’s verified Reddit-network snapshot, dated 5 August 2026. Memberships can overlap across communities.'},
 {id:'C',title:'Sora AI’s global Reddit growth ranking',label:'Archived growth dashboard',src:'/brand/portfolio-evidence/sora-growth-dashboard.png',width:1225,height:1311,alt:'Archived Subriff daily ranking. SoraAi is fifth among communities with at least ten thousand members, with 12.6 percent daily growth and 3.3 thousand daily additions.',caption:'r/SoraAi is fifth in this archived daily ranking of communities with 10K+ members.'},
 {id:'D',title:'49K Sora AI Discord members',label:'Discord membership snapshot',src:'/brand/portfolio-evidence/sora-discord-members.png',width:608,height:452,alt:'AI World Builders by r/SoraAI Discord invitation showing 48,971 members and 4,304 online.',caption:'The invitation shows 48,971 members. The portfolio reports 43K joining in about one week through the Reddit campaign.'},
] as const;
const IDS=PROOFS.map(p=>p.id);
type Proof=typeof PROOFS[number];
export function PortfolioProof(){
 const [preview,setPreview]=useState<Proof|null>(null),[zoom,setZoom]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>{if(!preview){dialog.current?.close();return;}const old=document.body.style.overflow;dialog.current?.showModal();document.body.style.overflow='hidden';return()=>{document.body.style.overflow=old;opener.current?.focus({preventScroll:true})};},[preview]);
 return <section className={s.proof} id="marketing-proof" aria-labelledby="growth-title">
  <TechBrushes className={s.traces}/>
  <header className={s.heading}><span>Past accomplishments</span><h2 id="growth-title">I have done this<br/><em>before.</em></h2></header>
  <div className={s.metrics} aria-label="Portfolio highlights">
   <div data-metric="reddit-ranking"><strong>#5</strong><span>Sora AI for daily Reddit growth<small>10K+ communities</small></span></div>
   <div data-metric="subreddits"><strong>2.03M</strong><span>Combined memberships across verified subreddits</span></div>
   <div data-metric="discord"><strong>49K</strong><span>Sora AI Discord members via Reddit</span></div><div data-metric="discord-week"><strong>43K</strong><span>Joined in about one week</span></div>
  </div>
  <div className={s.grid}>{PROOFS.map(item=><figure key={item.id} className={s.card} data-proof-card={item.id}>
    <figcaption><span className={s.code}>{item.id}</span><h3>{item.title}</h3></figcaption>
    {item.src?<button type="button" className={s.imageButton} aria-label={`Enlarge ${item.label}`} onClick={e=>{opener.current=e.currentTarget;setZoom(false);setPreview(item)}}><Image unoptimized src={item.src} width={item.width} height={item.height} alt={item.alt}/><span className={s.enlarge}><ZoomIn size={16}/>View original</span></button>:<div className={s.networkTotal}><strong>2,031,748</strong><span>combined memberships</span><ul><li><Check size={16}/>r/software <b>369,034</b></li><li><Check size={16}/>r/aipromptprogramming <b>235,911</b></li><li><Check size={16}/>r/Automate <b>156,386</b></li><li><Check size={16}/>r/Chatbots <b>136,605</b></li></ul><small>A few communities from the portfolio’s network.</small></div>}
    <p>{item.caption}</p>
  </figure>)}</div>
  <dialog ref={dialog} className={s.preview} aria-label="Portfolio evidence image" onCancel={()=>setPreview(null)} onClose={()=>setPreview(null)}><header><span>{preview?.label}</span><button type="button" aria-label={zoom?'Fit evidence image':'Zoom evidence image'} onClick={()=>setZoom(v=>!v)}>{zoom?<ZoomOut/>:<ZoomIn/>}</button><button type="button" aria-label="Close evidence image" onClick={()=>setPreview(null)}><X/></button></header><div className={s.viewport} data-zoom={zoom||undefined} tabIndex={0} aria-label="Evidence image viewport; scroll to pan">{preview?.src&&<Image unoptimized src={preview.src} width={preview.width} height={preview.height} alt={preview.alt}/>}</div></dialog>
 </section>
}
