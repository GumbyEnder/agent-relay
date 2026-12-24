'use client';
import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import s from './reactions-marketing.module.css';
const compared=new Set<string>();
export function revealComparison(group:string){compared.add(group);dispatchEvent(new CustomEvent('beezilla-comparison',{detail:group}));}
export function DoorFrame({children,className='',axis='vertical',serial,group='static',stage=0,forceOpen=false,managed=false}:{children:ReactNode;className?:string;axis?:'vertical'|'horizontal';serial?:string;group?:string;stage?:number;forceOpen?:boolean;managed?:boolean}){
 const ref=useRef<HTMLDivElement>(null);const [open,setOpen]=useState(false),[reduced,setReduced]=useState(false);
 useEffect(()=>{const media=matchMedia('(prefers-reduced-motion: reduce)');const change=()=>{setReduced(media.matches);if(media.matches&&!managed)setOpen(true)};change();media.addEventListener('change',change);
  const compare=(e:Event)=>{if((e as CustomEvent).detail===group)setOpen(true)};addEventListener('beezilla-comparison',compare);if(compared.has(group)||forceOpen)setOpen(true);
  let frame=0;const update=()=>{frame=0;const r=ref.current?.getBoundingClientRect();const offset=innerWidth>720?stage*innerHeight*.09:0;if(!managed&&r&&r.top+Math.min(r.height*.38,innerHeight*.32)+offset<=innerHeight*.82)setOpen(true)};const schedule=()=>{if(!frame)frame=requestAnimationFrame(update)};schedule();addEventListener('scroll',schedule,{passive:true});addEventListener('resize',schedule);
  return()=>{cancelAnimationFrame(frame);media.removeEventListener('change',change);removeEventListener('beezilla-comparison',compare);removeEventListener('scroll',schedule);removeEventListener('resize',schedule)};
 },[group,stage,forceOpen,managed]);
 return <div ref={ref} className={`${s.doorFrame} ${className}`} data-door-frame data-managed={managed||undefined} data-reveal-group={group} data-open={open||undefined} data-reduced={reduced||undefined} data-axis={axis} onFocusCapture={()=>setOpen(true)}><div className={s.doorContent}>{children}</div><div className={s.doorA} aria-hidden="true"/><div className={s.doorB} aria-hidden="true"/>{serial&&<span className={s.frameSerial}>{serial}</span>}</div>
}
