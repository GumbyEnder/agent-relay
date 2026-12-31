'use client';

/* oxlint-disable next/no-img-element, jsx-a11y/prefer-tag-over-role -- Preserve original mascot alpha and exact source crops; SVG image regions need accessible names. */

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, ChevronLeft, ChevronRight, Code2, Folder, Grid2X2, ListChecks, Menu, MessageCircle, Mic, Radio, Users, BarChart3, BookOpen, X, UserRound } from 'lucide-react';
import s from './website.module.css';

const ASSETS = '/brand/website';
const problems = ['Technically complex to set up.', 'You have to teach it to do everything.', 'Little clarity on how things are being done behind the scenes.'];
const benefits = [
  { title: 'Accessible', text: "Voice chat BeeZilla and he'll work out what you need, live.", detail: 'Live pushback and assumption-checking before time is spent building.', icon: UserRound },
  { title: 'Non-technical', text: 'He pulls in the best Skills, Agents & Orchestrations to get the job done.', detail: 'Borrow workflows and agent teams shared with the Hive.', icon: Code2 },
  { title: 'Followable', text: "He'll break down each step into tasks you can see.", detail: 'No hunting for skills or agent files. Follow the work through the board.', icon: ListChecks },
];
const steps = [
  ['Just talk it through.', 'BeeZilla asks questions to make sure you build the right thing.'],
  ['He gathers the context.', 'He organizes your idea and pulls in the information he needs.'],
  ['He plans the work.', 'He creates the tasks, puts them on the board, and recruits the right team from the Hive.'],
  ['He builds the team.', 'His team uses your existing subscriptions. You follow the tasks on the board.'],
  ['He checks their results.', 'He calls back to check that it worked. With your confirmation, he shares what worked with the Hive—not your project.'],
];
const lanes = [
  { title: 'To do', color: '#e4a500', tasks: ['Gather project notes', 'Confirm the audience', 'List requirements'] },
  { title: 'In progress', color: '#2875f5', tasks: ['Draft the homepage', 'Organize the content', 'Build the contact form'] },
  { title: 'Review', color: '#9943f1', tasks: ['Check the wording', 'Test the links', 'Review on mobile'] },
  { title: 'Done', color: '#208747', tasks: ['Connect the domain', 'Publish the page', 'Share the result'] },
];
const boardTabs = [ ['Board', Grid2X2], ['Live', Radio], ['Calls', MessageCircle], ['Agents', Users], ['Protocol', Code2], ['Analytics', BarChart3], ['Journal', BookOpen] ] as const;
const professions = ['doctor', 'lawyer', 'founder', 'designer'] as const;

function Hex({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`${s.hex} ${className}`}><span>{children}</span></span>;
}

function HeadMark() {
  return <svg aria-hidden="true" viewBox="0 0 64 64" className={s.headMark}>
    <path d="M20 20 15 8M44 20 49 8" stroke="#ddd" strokeWidth="3" />
    <circle cx="14" cy="7" r="5" fill="#ffc400" /><circle cx="50" cy="7" r="5" fill="#ffc400" />
    <path d="M10 34Q10 18 32 18Q54 18 54 34V42Q54 55 32 55Q10 55 10 42Z" fill="#fafafa" />
    <path d="M14 34Q14 23 32 23Q50 23 50 34V41Q50 50 32 50Q14 50 14 41Z" fill="#090909" />
    <rect x="21" y="32" width="7" height="9" rx="1.5" fill="white" /><rect x="36" y="32" width="7" height="9" rx="1.5" fill="white" />
  </svg>;
}

function Brushes({ dark = false }: { dark?: boolean }) {
  return <svg className={`${s.brushes} ${dark ? s.brushDark : ''}`} viewBox="0 0 1440 800" preserveAspectRatio="none" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth="1">
      <path d="M0 74H55L87 42H213M0 94H63L97 60H172M0 115H71L105 81H145M1440 640H1370L1330 680H1240M1440 662H1380L1340 702H1280M1440 690H1400L1365 725H1330" />
      <path d="M28 230V190L53 165V137M1410 87V161L1388 184V260M25 690V746L48 769H135M1020 24H1245L1270 49H1367" />
      <path d="M40 562H83L118 597H190M1370 325H1317L1297 345H1270" />
      {[ [213,42],[172,60],[145,81],[1240,680],[1280,702],[1330,725],[53,137],[1388,260],[135,769],[1367,49],[190,597],[1270,345] ].map(([cx,cy])=><circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="3" />)}
    </g>
    <g className={s.brushPulse} fill="#ffc400"><circle cx="172" cy="60" r="3"/><circle cx="1280" cy="702" r="3"/><circle cx="1388" cy="260" r="3"/><circle cx="190" cy="597" r="3"/></g>
    <g fill="currentColor">{Array.from({length:7},(_,i)=><path key={i} d={`M${1230+i*13} 754h8l-9 9h-8z`}/>)}</g>
  </svg>;
}

function SplitGeometry() {
  const cells = Array.from({length:12},(_,i)=>({x:980-i*49,y:35+i*84}));
  return <svg className={s.split} viewBox="0 0 1600 1080" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <pattern id="bz-micro" width="26" height="45" patternUnits="userSpaceOnUse"><path d="M13 0 26 7.5V22.5L13 30 0 22.5V7.5ZM0 22.5 13 30V45M26 22.5 13 30" fill="none" stroke="#888" strokeWidth=".6"/></pattern>
      <filter id="bz-glow"><feGaussianBlur stdDeviation="4"/></filter>
      <linearGradient id="bz-metal" x2="1" y2="1"><stop stopColor="#1b1b1b"/><stop offset=".5" stopColor="#060606"/><stop offset="1" stopColor="#464646"/></linearGradient>
    </defs>
    <path d="M0 0H1080L1080 36 1024 69 1024 132 969 164 969 229 913 261 913 325 858 357 858 421 802 453 802 517 747 549 747 613 691 645 691 709 636 741 636 805 580 837 580 901 525 933 525 997 469 1029V1080H0Z" fill="#070707"/>
    <path d="M1080 0V36L1024 69V132L969 164V229L913 261V325L858 357V421L802 453V517L747 549V613L691 645V709L636 741V805L580 837V901L525 933V997L469 1029V1080" fill="none" stroke="#ffc400" strokeWidth="10" opacity=".48" filter="url(#bz-glow)"/>
    <path className={s.seamPulse} d="M1080 0V36L1024 69V132L969 164V229L913 261V325L858 357V421L802 453V517L747 549V613L691 645V709L636 741V805L580 837V901L525 933V997L469 1029V1080" fill="none" stroke="#ffc400" strokeWidth="2.5"/>
    {cells.map(({x,y},i)=><g key={i}><path d={`M${x} ${y-47}l41 23.5v47L${x} ${y+47}l-41-23.5v-47Z`} fill="url(#bz-metal)" stroke="#5c5c5c" strokeWidth="1"/><path d={`M${x+65} ${y-20}l28 16v32l-28 16-28-16v-32Z`} fill="url(#bz-micro)" stroke="#a5a5a5" opacity=".42"/></g>)}
    <g opacity=".22" fill="none" stroke="#a7a7a7"><path d="M0 590H58L112 536H227L281 481H369M0 612H82L132 562H238L290 510H391M0 650H98L155 593H247L303 536H435M0 690H105L175 620H264L319 564H421M0 730H110L195 646H285L334 595H459"/></g>
    <g className={s.confusionTiles} fill="#181818" stroke="#323232"><rect x="20" y="262" width="90" height="46" transform="rotate(-9 20 262)"/><rect x="85" y="347" width="65" height="41" transform="rotate(7 85 347)"/><rect x="10" y="447" width="110" height="42" transform="rotate(-6 10 447)"/></g>
  </svg>;
}

function Waveform() {
  return <div className={s.waveform} aria-hidden="true">{Array.from({length:49},(_,i)=><i key={i} style={{height:`${6+Math.pow(Math.sin(i*1.7),2)*(i%13<7?38:13)}px`,animationDelay:`${i*.038}s`}}/>)}</div>;
}

function CharacterCrop({ step }: { step: number }) {
  const crop = ['1430 78 315 202','1410 292 315 174','1370 479 340 195','1400 683 300 162','350 10 990 930'][step];
  return <svg viewBox={crop} role="img" aria-label={['BeeZilla listens toward the voice','BeeZilla investigates with the magnifying glass clear of both eyes','BeeZilla presents the work with an open palm','BeeZilla beckons the team toward him','BeeZilla holds the result check and one telephone, giving a thumbs-up'][step]} className={`${s.characterCrop} ${step===4?s.resultCrop:''}`}><image href={`${ASSETS}/${step===4?'result-check.png':'orchestration-reference.png'}`} width={step===4?'1672':'1920'} height={step===4?'941':'1080'}/></svg>;
}

function Evidence({ step }: { step: number }) {
  if (step===0) return <Waveform/>;
  if (step===1) return <div className={s.connectedFolders} aria-label="Four folders connected by yellow lines">{[0,1,2,3].map(i=><span key={i}><Folder strokeWidth={1.4}/></span>)}</div>;
  if (step===2) return <div className={s.miniBoard} aria-label="A single four-lane task board">{lanes.map((l,i)=><div key={l.title}><small>{l.title}</small>{Array.from({length:[3,2,2,3][i]},(_,n)=><i key={n}><b/><b/></i>)}</div>)}</div>;
  return <div className={s.teamCards} aria-label="One connected team">{[0,1,2,3].map(i=><span key={i}><UserRound/><i/><i/></span>)}</div>;
}

function ProductBoard({ progress, setProgress, project }: { progress: number; setProgress: (n:number)=>void; project:string }) {
  const [tab,setTab]=useState('Board');
  const stage=Math.min(3,Math.round(progress*3));
  return <div className={s.boardShell}>
    <div className={s.boardTop}><span><i/> {project || 'Homepage project'}</span><span className={s.demoLabel}>Interactive preview</span></div>
    <div className={s.boardBody}>
      <div className={s.boardNav} role="tablist" aria-label="Project views">{boardTabs.map(([name,Icon])=><button key={name} role="tab" aria-selected={tab===name} aria-controls="bz-board-content" onClick={()=>setTab(name)}><Icon size={19}/><span>{name}</span></button>)}</div>
      <div id="bz-board-content" role="tabpanel" className={s.boardContent}>
        {tab==='Board' ? <>
          <div className={s.boardLanes}>{lanes.map((lane,index)=><div className={s.lane} key={lane.title} style={{'--lane-color':lane.color} as CSSProperties}>
            <h3>{lane.title}<i/></h3><div className={s.travelSlot} style={{height:index===0?191:195*Math.max(...[0,1,2].map(n=>Math.min(1,Math.max(0,(1-Math.abs(Math.min(1,Math.max(0,(progress-n*.09)/(1-n*.09)))*3-index))*8))))}} aria-hidden="true"/>
            {(index===0?[]:lane.tasks).map(task=><button key={task} className={`${s.taskCard} ${task==='Check the wording'?s.contactCard:''}`} onClick={()=>setProgress(index/3)}>{task}<i/></button>)}
          </div>)}</div>
          {lanes[0].tasks.map((task,index)=><div key={task} className={s.movingTask} style={{'--progress':Math.min(1,Math.max(0,(progress-index*.09)/(1-index*.09))),'--task-row':index} as CSSProperties}><span>{task}</span><Check size={16} style={{opacity:stage===3?1:0}}/></div>)}
        </> : <div className={s.boardView}>
          <span className={s.demoLabel}>Homepage project · preview</span><h3>{tab}</h3>
          {tab==='Live'&&<><Waveform/><p>The project is at <strong>{lanes[stage].title.toLowerCase()}</strong>.</p></>}
          {tab==='Calls'&&<><p>Talk through what you want to build, then check the result together.</p><div className={s.viewLine}><Mic size={22}/><span>Project conversation</span></div></>}
          {tab==='Agents'&&<><p>The team follows the tasks on your board.</p><div className={s.viewLine}><Users size={25}/><span>Research · Writing · Building · Review</span></div></>}
          {tab==='Protocol'&&<><p>Agree on the goal. Gather the context. Plan the tasks. Build the team. Verify the result.</p><div className={s.viewLine}><Check/><span>Your confirmation comes before sharing what worked.</span></div></>}
          {tab==='Analytics'&&<><p>Follow the work by stage.</p><div className={s.previewStats}>{lanes.map((l,i)=><span key={l.title}><b>{l.tasks.length-(i===0?3:0)+(i===stage?3:0)}</b>{l.title}</span>)}</div></>}
          {tab==='Journal'&&<><p>Gather project notes</p><ol className={s.journal}>{lanes.slice(0,stage+1).map(l=><li key={l.title}><Check size={16}/>{l.title}</li>)}</ol></>}
        </div>}
      </div>
    </div>
    <div className={s.boardControls}><span><i/> {lanes[stage].title}</span><div><button aria-label="Previous task stage" disabled={stage===0} onClick={()=>{setTab('Board');setProgress((stage-1)/3);}}><ChevronLeft size={18}/></button><span>0{stage+1} / 04</span><button aria-label="Next task stage" disabled={stage===3} onClick={()=>{setTab('Board');setProgress((stage+1)/3);}}><ChevronRight size={18}/></button></div></div>
  </div>;
}

export function BeeZillaWebsite() {
  const [menu,setMenu]=useState(false);
  const [profession,setProfession]=useState<string>('doctor');
  const [progress,setProgress]=useState(0);
  const [idea,setIdea]=useState('');
  const [project,setProject]=useState('');
  const [dialog,setDialog]=useState<'voice'|'pricing'|null>(null);
  const [expandedBenefit,setExpandedBenefit]=useState<string|null>(null);
  const boardSection=useRef<HTMLElement>(null);
  const dialogRef=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{
    const node=dialogRef.current;
    if(dialog&&node&&!node.open) node.showModal();
    if(!dialog&&node?.open) node.close();
  },[dialog]);
  useEffect(()=>{
    const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
    let pending=false;
    const update=()=>{pending=false;if(reduced.matches||!boardSection.current)return;const r=boardSection.current.getBoundingClientRect();const distance=r.height-window.innerHeight;if(distance>0&&r.top<0&&r.bottom>window.innerHeight)setProgress(Math.min(1,Math.max(0,-r.top/distance)));};
    const scroll=()=>{if(!pending){pending=true;requestAnimationFrame(update);}};
    window.addEventListener('scroll',scroll,{passive:true});return()=>window.removeEventListener('scroll',scroll);
  },[]);
  useEffect(()=>{
    const context=(document as Document & {modelContext?:{registerTool:(tool:unknown,options:{signal:AbortSignal})=>Promise<void>|void}}).modelContext;
    if(!context?.registerTool)return;
    const lifecycle=new AbortController();
    Promise.resolve(context.registerTool({name:'select_beezilla_profession',description:'Select a profession in the visible BeeZilla website example.',inputSchema:{type:'object',properties:{profession:{type:'string',enum:professions}},required:['profession'],additionalProperties:false},annotations:{readOnlyHint:false},execute:async(input:unknown)=>{const value=(input as {profession?:string})?.profession;if(!professions.some(p=>p===value))throw new Error('Choose doctor, lawyer, founder, or designer.');setProfession(value!);await new Promise(requestAnimationFrame);return{profession:value};}},{signal:lifecycle.signal})).catch(()=>{});
    return()=>lifecycle.abort();
  },[]);
  function closeDialog(){setDialog(null);trigger.current?.focus();}
  function openDialog(kind:'voice'|'pricing',button:HTMLButtonElement){trigger.current=button;setDialog(kind);setMenu(false);}
  return <main className={s.website}>
    <a href="#how-it-works" className={s.skip}>Skip to how it works</a>
    <header className={s.header}>
      <a className={s.brand} href="#home" aria-label="BeeZilla.net home"><HeadMark/><span>BeeZilla<span className={s.domain}>.net</span></span></a>
      <button className={s.menuToggle} aria-label={menu?'Close menu':'Open menu'} aria-expanded={menu} aria-controls="bz-navigation" onClick={()=>setMenu(!menu)}>{menu?<X/>:<Menu/>}</button>
      <nav id="bz-navigation" className={menu?s.navOpen:''} aria-label="Main navigation">
        <a href="#home" onClick={()=>setMenu(false)}>Home</a><a href="#how-it-works" onClick={()=>setMenu(false)}>How it works</a><a href="#see-the-board" onClick={()=>setMenu(false)}>See the board</a><button onClick={e=>openDialog('pricing',e.currentTarget)}>Pricing</button><a href="https://github.com/OWNER-ACCOUNT/BeeZillaAI" target="_blank" rel="noreferrer">Open source</a>
      </nav>
      <span className={s.headerDecal} aria-hidden="true">{'/////'}</span>
    </header>

    <section id="home" className={s.hero} aria-labelledby="bz-headline">
      <SplitGeometry/><Brushes/>
      <h1 id="bz-headline" className={s.heroTitle}><span>From confusion</span><span>to clarity.</span></h1>
      <div className={s.problemColumn}><ul>{problems.map(p=><li key={p}><Hex><X strokeWidth={3}/></Hex><span>{p}</span></li>)}</ul><h2>Stop spending<br className={s.desktopBreak}/> more time fixing<br className={s.desktopBreak}/> than building.</h2><span className={s.shortRail} aria-hidden="true"/></div>
      <div className={s.conversation}><h2>Just talk it through.</h2><p>BeeZilla asks questions to make sure you build the right thing.</p><Waveform/><button className={s.talkButton} onClick={e=>openDialog('voice',e.currentTarget)}><Mic size={25}/><span>Talk to BeeZilla</span></button></div>
      <img className={s.heroRobot} src={`${ASSETS}/hero-mascot.png`} width="1447" height="1087" alt="BeeZilla presents the conversation with an expressive tilted head and open hand." fetchPriority="high"/>
      <div className={s.benefits}>{benefits.map(({title,text,detail,icon:Icon})=><div key={title} className={s.benefit}><Hex><Icon size={26}/></Hex><div><button className={s.benefitHeading} aria-expanded={expandedBenefit===title} onClick={()=>setExpandedBenefit(expandedBenefit===title?null:title)}>{title}<span aria-hidden="true">+</span></button><p>{text}</p>{expandedBenefit===title&&<p className={s.benefitDetail}>{detail}</p>}</div></div>)}</div>
    </section>

    <section id="how-it-works" className={s.orchestration} aria-labelledby="bz-how-title">
      <div className={s.sectionHeading}><Brushes/><h2 id="bz-how-title">Speak to BeeZilla.<br/><span>He does the rest.</span></h2><div className={s.headingRule} aria-hidden="true"/></div>
      <ol className={s.stepList}>{steps.map(([title,body],i)=><li key={title} className={`${s.step} ${i%2?s.darkStep:''}`} data-step={i+1}>
        <Brushes dark={i%2===1}/><div className={s.stepInner}><Hex className={s.stepNumber}>{i+1}</Hex><div className={s.stepCopy}><h3>{title}</h3><p>{body}</p></div>{i===4?<div className={s.resultAssembly}><CharacterCrop step={i}/></div>:<><div className={s.evidence}><Evidence step={i}/></div><div className={s.stepMascot}><CharacterCrop step={i}/></div></>}</div>
      </li>)}</ol>
    </section>

    <section ref={boardSection} id="see-the-board" className={s.boardSection} aria-labelledby="bz-board-title">
      <div className={s.boardSticky}><Brushes/><div className={s.boardHeading}><h2 id="bz-board-title">Watch the<br/>work move.</h2><p>BeeZilla turns each task into cards you can follow.</p></div>
        <div className={s.boardStage}><div className={s.boardMascot}><img src={`${ASSETS}/board-mascot.png`} width="1672" height="941" alt="BeeZilla leans over the board, looking and pointing down at a task." loading="lazy"/></div><ProductBoard progress={progress} setProgress={setProgress} project={project}/></div>
        <div className={s.professionBlock}><p>You&apos;re already a <strong>{profession}</strong>,<br className={s.mobileBreak}/> let BeeZilla do the technical work.</p><div className={s.professions} role="group" aria-label="Choose your profession">{professions.map(p=><button key={p} aria-pressed={profession===p} onClick={()=>setProfession(p)}><Hex><Check size={20}/></Hex><span>{p}</span></button>)}</div></div>
      </div>
    </section>

    <footer className={s.footer} id="subscriptions"><Brushes dark/><div className={s.footerInner}><div className={s.laptop}><img src={`${ASSETS}/laptop-mascot.png`} width="1448" height="1086" alt="BeeZilla looks down at the screen of his silver laptop, angled to the right." loading="lazy"/></div><p>Works with your existing<br/><a href="https://openai.com/codex/" target="_blank" rel="noreferrer">Codex</a> or <a href="https://claude.com/product/claude-code" target="_blank" rel="noreferrer">Claude Code</a> subscription.</p></div><div className={s.footerLine}><a href="#home">BeeZilla.net</a><Link href="/presentation/2">The Journey <ArrowRight size={15}/></Link><span aria-hidden="true">{'/////'}</span></div></footer>

    <dialog ref={dialogRef} className={s.dialog} onCancel={closeDialog} onClose={()=>setDialog(null)} aria-labelledby="bz-dialog-title">
      <button className={s.dialogClose} aria-label="Close" onClick={closeDialog}><X/></button>
      {dialog==='pricing'?<><Hex><Check/></Hex><h2 id="bz-dialog-title">Set up once.<br/>Run locally.</h2><p>The proposed model is a one-time setup payment to automate getting started. Once configured, your setup runs locally with your existing subscriptions.</p><p>This preview does not include pricing.</p><a href="#subscriptions" className={s.dialogLink} onClick={closeDialog}>See supported subscriptions <ArrowRight size={18}/></a></>:<><Hex><Mic/></Hex><h2 id="bz-dialog-title">What would you<br/>like to build?</h2><p>Try the project preview. A live voice conversation isn&apos;t connected yet.</p><form onSubmit={e=>{e.preventDefault();if(!idea.trim())return;setProject(idea.trim().slice(0,100));setProgress(0);closeDialog();document.getElementById('see-the-board')?.scrollIntoView({behavior:'smooth'});}}><label htmlFor="bz-project">Your idea</label><textarea id="bz-project" value={idea} onChange={e=>setIdea(e.target.value)} placeholder="A homepage for my business" maxLength={200} required rows={3}/><button type="submit" className={s.talkButton}>See it on the board <ArrowRight size={20}/></button><small>This example stays in this page. It doesn&apos;t run agents or charge your subscriptions.</small></form></>}
    </dialog>
  </main>;
}
