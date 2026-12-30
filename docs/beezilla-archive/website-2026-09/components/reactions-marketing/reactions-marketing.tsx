'use client';

import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {ReactNode,RefObject} from 'react';
import {ArrowDown,ArrowUp,Check,ChevronLeft,ChevronRight,Code2,Copy,MessageSquare,Monitor,RotateCcw,ShieldCheck,X,ZoomIn,ZoomOut} from 'lucide-react';
import {REACTIONS,ROUNDS,TREATMENTS,MARKETING_LAYOUTS,EVOLUTION_OPTIONS,ZOOM_OPTIONS,SCIENCE_OPTIONS,readEvolution,readLayout,readOption} from './content';
import type {EvolutionOption} from './content';
import s from './reactions-marketing.module.css';
import previewStyles from './portfolio-proof.module.css';
import {PortfolioProof} from './portfolio-proof';
import Image from 'next/image';
import {TechBrushes} from './tech-brushes';
import {CommunityChallenge} from './community-challenge';
import {STORY_OPTIONS,readStory} from './story-options';
import {BuildEvolution} from './build-evolution';
import {DoorFrame,revealComparison} from './door-frame';
import {BreadcrumbsStrategy} from './breadcrumbs-strategy';

function Traces(){return <TechBrushes className={s.traces}/>;}

function QuoteText({index}:{index:number}){
  const item=REACTIONS[index];const at=item.text.indexOf(item.emphasis);
  return <>{item.text.slice(0,at)}<em>{item.emphasis}</em>{item.text.slice(at+item.emphasis.length)}</>;
}

export function ReactionsMarketing({standalone=false}:{standalone?:boolean}){
  const root=useRef<HTMLDivElement>(null), market=useRef<HTMLElement>(null), reaction=useRef<HTMLElement>(null), challenge=useRef<HTMLElement>(null), evolution=useRef<HTMLElement>(null),zoomStory=useRef<HTMLElement>(null),scienceStory=useRef<HTMLElement>(null),novelStory=useRef<HTMLElement>(null);
  const toggle=useRef<HTMLButtonElement>(null);
  const comparisonScroll=useRef<{top:number;left:number}|null>(null);
  const [layout,setLayout]=useState<string>('original-1'),[evolutionOption,setEvolutionOption]=useState<EvolutionOption>('cow');
  const [zoomOption,setZoomOption]=useState('island'),[scienceOption,setScienceOption]=useState('eclipse'),[storyOption,setStoryOption]=useState('picnic');
  const [rx,setRx]=useState(0),[plan,setPlan]=useState(0),[active,setActive]=useState<'reactions'|'opening'|'marketing'|'evolution'|'zoom'|'science'|'story'>('reactions');
  const [visible,setVisible]=useState(standalone),[panel,setPanel]=useState(false),[copyState,setCopyState]=useState('Copy this mix');
  useLayoutEffect(()=>{const position=comparisonScroll.current;if(position){window.scrollTo({...position,behavior:'instant'});comparisonScroll.current=null;}},[evolutionOption,zoomOption,scienceOption,storyOption,plan,rx,layout]);
  useEffect(()=>{
    const read=()=>{const q=new URLSearchParams(location.search);setRx(readOption(q.get('reactionOption')));setPlan(readOption(q.get('marketingOption'),ROUNDS.length));setLayout(readLayout(q.get('marketingLayout')));setEvolutionOption(readEvolution(q.get('evolutionOption')));setZoomOption(q.get('zoomReview')==='9'?(ZOOM_OPTIONS.find(x=>x.id===q.get('zoomOption'))?.id??'island'):'island');setScienceOption(SCIENCE_OPTIONS.find(x=>x.id===q.get('scienceOption'))?.id??'eclipse');setStoryOption(readStory(q.get('storyOption')));};read();addEventListener('popstate',read);
    let frame=0;
    const update=()=>{frame=0;const r=root.current?.getBoundingClientRect(),m=market.current?.getBoundingClientRect(),c=challenge.current?.getBoundingClientRect(),e=evolution.current?.getBoundingClientRect(),z=zoomStory.current?.getBoundingClientRect(),sc=scienceStory.current?.getBoundingClientRect(),st=novelStory.current?.getBoundingClientRect();if(!r||!m||!c||!e||!z||!sc||!st)return;const line=innerHeight*.46;setVisible(r.top<(standalone?innerHeight*.62:1)&&r.bottom>100&&st.bottom>line);setActive(st.top<=line?'story':sc.top<=line?'science':z.top<=line?'zoom':e.top<=line?'evolution':m.top>line?'reactions':c.top>line?'opening':'marketing')};
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(update);};schedule();addEventListener('scroll',schedule,{passive:true});addEventListener('resize',schedule);
    return()=>{removeEventListener('popstate',read);removeEventListener('scroll',schedule);removeEventListener('resize',schedule);cancelAnimationFrame(frame);};
  },[]);
  useEffect(()=>{if(!panel)return;const close=(event:KeyboardEvent)=>{if(event.key==='Escape'){setPanel(false);toggle.current?.focus();}};addEventListener('keydown',close);return()=>removeEventListener('keydown',close);},[panel]);
  const change=(kind:'reactions'|'marketing',next:number,review=false)=>{
    comparisonScroll.current={top:window.scrollY,left:window.scrollX};revealComparison(kind==='reactions'?'reactions':'theme');
    const count=kind==='reactions'?TREATMENTS.length:ROUNDS.length;const n=(next+count)%count;if(kind==='reactions')setRx(n);else setPlan(n);setCopyState('Copy this mix');
    const url=new URL(location.href);url.searchParams.set(kind==='reactions'?'reactionOption':'marketingOption',String(n+1));history.replaceState(history.state,'',url);
    if(review)setActive(kind);
  };
  const changeLayout=(value:string)=>{comparisonScroll.current={top:window.scrollY,left:window.scrollX};revealComparison('opening');const next=readLayout(value);setLayout(next);setCopyState('Copy this mix');const u=new URL(location.href);u.searchParams.set('marketingLayout',next);history.replaceState(history.state,'',u);};
  const changeEvolution=(value:string)=>{revealComparison('evolution');const next=readEvolution(value);if(next!==evolutionOption)comparisonScroll.current={top:window.scrollY,left:window.scrollX};setEvolutionOption(next);setCopyState('Copy this mix');const url=new URL(location.href);url.searchParams.set('evolutionOption',next);history.replaceState(history.state,'',url);};
  const changeSequence=(kind:'evolution'|'zoom'|'science'|'story',value:string)=>{if(kind==='evolution'){changeEvolution(value);return}comparisonScroll.current={top:scrollY,left:scrollX};revealComparison(kind);if(kind==='zoom')setZoomOption(value);else if(kind==='story')setStoryOption(readStory(value));else setScienceOption(value);const url=new URL(location.href);url.searchParams.set(kind==='zoom'?'zoomOption':kind==='story'?'storyOption':'scienceOption',value);if(kind==='zoom')url.searchParams.set('zoomReview','9');history.replaceState(history.state,'',url)};
  const jump=(kind:'reactions'|'marketing')=>{(kind==='reactions'?reaction.current:market.current)?.scrollIntoView({behavior:'instant',block:'start'});setActive(kind==='marketing'?'opening':'reactions');setPanel(false);};
  const treatment=TREATMENTS[rx], round=ROUNDS[plan];
  const sequenceOptions=active==='story'?STORY_OPTIONS:active==='zoom'?ZOOM_OPTIONS:active==='science'?SCIENCE_OPTIONS:EVOLUTION_OPTIONS;
  const sequenceValue=active==='story'?storyOption:active==='zoom'?zoomOption:active==='science'?scienceOption:evolutionOption;
  const sequenceActive=active==='evolution'||active==='zoom'||active==='science'||active==='story';
  const current=active==='reactions'?rx:active==='opening'?MARKETING_LAYOUTS.findIndex(item=>item.id===layout):sequenceActive?sequenceOptions.findIndex(item=>item.id===sequenceValue):plan;
  const optionCount=active==='reactions'?TREATMENTS.length:active==='opening'?MARKETING_LAYOUTS.length:sequenceActive?sequenceOptions.length:ROUNDS.length;
  const step=(direction:number)=>{if(active==='opening')changeLayout(MARKETING_LAYOUTS[(current+direction+optionCount)%optionCount].id);else if(active==='evolution'||active==='zoom'||active==='science'||active==='story')changeSequence(active,sequenceOptions[(current+direction+optionCount)%optionCount].id);else change(active,current+direction,true)};
  const optionLabel=active==='opening'?'opening layout':sequenceActive?`${active} sequence`:`${active} option`;
  const layoutIndex=layout==='current'?0:Number(layout.split('-')[1]);
  const layoutSelect=<select aria-label="Marketing layout" value={layout} onChange={e=>changeLayout(e.target.value)}>{MARKETING_LAYOUTS.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>;
  return <div ref={root} className={s.continuation} data-audience-continuation>
    <section ref={reaction} id="people-say" className={s.reactions} data-reaction-option={rx+1} aria-labelledby="reaction-title">
      <Traces/>
      <header className={s.reactionHeader}><span className={s.sectionLabel}>The first reactions</span><h2 id="reaction-title">{treatment.intro}</h2><p>{treatment.sub}</p><span className={s.smallRule}/></header>
      <div className={s.quoteGrid}>
        {treatment.order.map((q,i)=><DoorFrame group="reactions" key={i} className={s.quoteFrame} axis={rx%3===1?'horizontal':'vertical'} serial={`${String(i+1).padStart(2,'0')} / REACTION`}><figure className={s.quote} data-quote-index={q}><span className={s.quoteMark} aria-hidden="true">“</span><blockquote><QuoteText index={q}/></blockquote><span className={s.quoteCorner} aria-hidden="true"/></figure></DoorFrame>)}
      </div>
      
      <p className={s.helpOffer}>People got so excited, they offered to help me build the server to make this happen.</p>
      <a className={s.nextChapter} href="#marketing-plan">The marketing plan <ArrowDown size={18}/></a>
    </section>

    <section ref={market} id="marketing-plan" className={s.marketing} data-marketing-option={plan+1} data-layout-index={layoutIndex} aria-labelledby="marketing-title">
      <header className={s.marketingHeader}><Traces/><span className={s.sectionLabel}>The marketing plan</span><h2 id="marketing-title">Now, the marketing plan.</h2></header>
      <DoorFrame group="opening" className={s.marketDoor} axis="vertical" serial="01 / THE OPENING">
        <div className={s.marketOpening} data-opening-style={layout==='current'?'later':'original'}>
          {layout!=='current'&&<span className={s.communityTag}><b>r/</b>Proposed Reddit community</span>}
          <h3>{layout==='current'?<><span>r/</span>BestPrompt<wbr/>GetsMade</>:<>r/BestPrompt<br/><em>GetsMade</em></>}</h3>
          <p>We bring the theme. They comment the prompt.<br/><strong>Top-voted comment wins.</strong></p>
          {layout==='current'&&<div className={s.openingMeta}><span>Proposed Reddit community</span></div>}<Traces/>
        </div>
      </DoorFrame>

      <section ref={challenge} className={s.challenge} id="marketing-round" aria-labelledby="challenge-title">
        <div className={s.challengeIntro}><span className={s.sectionLabel}>The theme</span><h2 id="challenge-title">We bring the constraints.<br/><em>They bring the creativity.</em></h2><div className={s.themePicker}><label htmlFor="round-theme">Explore {ROUNDS.length} round ideas</label><select id="round-theme" value={plan} onChange={e=>change('marketing',Number(e.target.value))}>{ROUNDS.map((r,i)=><option value={i} key={r.name}>{String(i+1).padStart(2,'0')} · {r.name}</option>)}</select></div></div>
        <DoorFrame group="theme" className={s.postFrame} axis="horizontal">
          <article className={s.redditPost}><div className={s.postTop}><span className={s.redditMark}>r/</span><div><strong>r/BestPromptGetsMade</strong><small>Example round · 24-hour format</small></div><span className={s.postFlair}>PROMPT JAM</span></div><h3>{round.headline}</h3><p className={s.specialRule}>{round.special}</p><ul>{round.rules.map(rule=><li key={rule}><Check size={18}/>{rule}</li>)}</ul><div className={s.entryRule}>One comment = one complete prompt.<br/><strong>60 words. Make them count.</strong></div><div className={s.examplePrompt}><span>{plan===0?'Top-voted comment':'A comment could say'}</span><p>{round.prompt}</p><div><ArrowUp size={17}/><span>Vote on the ideas</span><MessageSquare size={17}/></div></div><p className={s.postClose}>The top-voted comment gets made.</p></article>
        </DoorFrame>
        <p className={s.themeCategories}>Games · Websites · Useful tools · Science · Stories</p>
      </section>

      <BuildEvolution option={evolutionOption} sectionRef={evolution}/>
      <BuildEvolution kind="zoom" option={zoomOption} sectionRef={zoomStory}/>
      <BuildEvolution kind="science" option={scienceOption} sectionRef={scienceStory}/>
      <BuildEvolution kind="story" option={storyOption} sectionRef={novelStory}/>
      <CommunityChallenge/>
      <section className={s.process} id="marketing-process" aria-labelledby="process-title"><Traces/><h2 id="process-title">Choosing and building<br/><em>the winning prompt.</em></h2><p className={s.processIntro}>The top-voted comment sets the direction. BeeZilla builds it on my server, then the community votes on what comes next.</p><div className={s.processGrid}>
        {[{title:'People submit prompts and vote',body:'Each comment describes a build or a new feature. The community votes for the ideas it wants to see made.',Icon:MessageSquare},{title:'The top-voted comment wins',body:'Keep the theme and rules clear. The most-voted prompt becomes the next change.',Icon:ShieldCheck},{title:'The winner is built and tested',body:'BeeZilla sends the winning prompt to my server for compute, building and testing.',Icon:Monitor},{title:'The result starts the next round',body:'Post the working result and credit the person who suggested it. The community proposes the next feature for the same evolving build.',Icon:RotateCcw}].map(({title,body,Icon},i)=><DoorFrame className={s.processFrame} key={title}><article><span className={s.stepNumber}>{i+1}</span><Icon size={34} strokeWidth={1.4}/><h3>{title}</h3><p>{body}</p></article></DoorFrame>)}
      </div><div className={s.serverLine}><Code2 size={22}/><strong>Generation runs on my server.</strong><span>The full workflow is designed to run automatically.</span></div></section>

      <PortfolioProof/>
      <BreadcrumbsStrategy/>
    </section>

    <aside className={s.picker} hidden={!visible} data-marketing-picker data-active-chapter={active==='reactions'?'reactions':'marketing'} data-picker-scope={active} aria-label="Reactions and marketing options">
      {panel&&<div className={s.pickerPanel}><header>Mix your options<button aria-label="Close continuation options" onClick={()=>{setPanel(false);toggle.current?.focus();}}><X size={18}/></button></header><div className={s.chapterTabs}><button data-current={active==='reactions'} onClick={()=>jump('reactions')}>Reactions</button><button data-current={active!=='reactions'} onClick={()=>jump('marketing')}>Marketing</button></div>
        <label>Reaction layout<select aria-label="Reaction layout" value={rx} onChange={e=>change('reactions',Number(e.target.value),true)}>{TREATMENTS.map((x,i)=><option key={x.name} value={i}>{String(i+1).padStart(2,'0')} · {x.name}</option>)}</select></label><label>Marketing display{layoutSelect}</label><label>Evolution sequence<select aria-label="Evolution sequence" value={evolutionOption} onChange={e=>changeEvolution(e.target.value)}>{EVOLUTION_OPTIONS.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Zoom-out sequence<select aria-label="Zoom-out sequence" value={zoomOption} onChange={e=>changeSequence('zoom',e.target.value)}>{ZOOM_OPTIONS.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Science sequence<select aria-label="Science sequence" value={scienceOption} onChange={e=>changeSequence('science',e.target.value)}>{SCIENCE_OPTIONS.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Story sequence<select aria-label="Story sequence" value={storyOption} onChange={e=>changeSequence('story',e.target.value)}>{STORY_OPTIONS.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Marketing round<select aria-label="Marketing round" value={plan} onChange={e=>change('marketing',Number(e.target.value),true)}>{ROUNDS.map((x,i)=><option key={x.name} value={i}>{String(i+1).padStart(2,'0')} · {x.name}</option>)}</select></label>
        <button className={s.copyButton} onClick={async()=>{try{await navigator.clipboard.writeText(location.href);setCopyState('Copied');}catch{setCopyState('Link is in your address bar');}}}><Copy size={16}/>{copyState}</button><p>Earlier layouts stay available with the latest wording. Some original options share the same opening.</p></div>}
      <div className={s.pickerRail} onKeyDown={event=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();step(event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:1);}}}><button aria-label={`Previous ${optionLabel}`} onClick={()=>step(-1)}><ChevronLeft size={17}/></button><button ref={toggle} aria-label="Open continuation options" aria-expanded={panel} onClick={()=>setPanel(v=>!v)}><span aria-live="polite">{active==='reactions'?'Reactions':active==='opening'?'Opening':active==='evolution'?'Evolution':active==='zoom'?'Zoom out':active==='science'?'Science':active==='story'?'Story':'Round ideas'} · {String(current+1).padStart(2,'0')}/{optionCount}</span></button><button aria-label={`Next ${optionLabel}`} onClick={()=>step(1)}><ChevronRight size={17}/></button></div>
    </aside>
  </div>;
}
