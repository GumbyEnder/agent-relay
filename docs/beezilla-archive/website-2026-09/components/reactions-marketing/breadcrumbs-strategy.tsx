import Image from 'next/image';
import {ArrowDown,ArrowRight,ArrowUpRight,Check,MessagesSquare,Handshake,Sprout} from 'lucide-react';
import {TechBrushes} from './tech-brushes';
import s from './breadcrumbs-strategy.module.css';

const initiatives=[
 {title:'Prompt-to-game jams',short:'Games',detail:'r/BestPromptGetsMade'},
 {title:'Images that evolve',short:'Images',detail:'One prompt at a time'},
 {title:'Useful tool challenges',short:'Tools',detail:'Build something people need'},
 {title:'Experiments & demos',short:'Demos',detail:'Share what actually works'},
 {title:'Community-hosted rounds',short:'Rounds',detail:'More subreddits, more ideas'},
];

export function BreadcrumbsStrategy(){return <section className={s.strategy} id="breadcrumbs-strategy" aria-labelledby="strategy-title">
 <div className={s.redditReach}>
  <TechBrushes className={s.traces}/>
  <header className={s.heading}>
   <span className={s.eyebrow}>The reach we’re aiming for</span>
   <h2 id="strategy-title">Bring millions<br/>from <em>across Reddit.</em></h2>
   <p>Turn that reach into a close community people care about.</p>
  </header>
  <div className={s.sourcesLabel}><span>Proposed subreddit initiatives</span><span>Many ways to discover the work</span></div>
  <ol className={s.sources}>{initiatives.map(item=><li key={item.title} aria-label={`${item.title}: ${item.detail}`}><span className={s.redditBadge} aria-label="Reddit">r/</span><h3><span className={s.fullSource}>{item.title}</span><span className={s.shortSource}>{item.short}</span></h3><p>{item.detail}</p></li>)}</ol>
  <div className={s.convergence} role="img" aria-label="Five Reddit initiative paths converge into one selective admission process and descend to Breadcrumbs.">
   <svg viewBox="0 0 1000 320" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <defs><linearGradient id="reddit-to-breadcrumbs" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="320"><stop offset="0" stopColor="#ff4500"/><stop offset=".48" stopColor="#d06f31"/><stop offset="1" stopColor="#9b6739"/></linearGradient></defs>
    <g fill="none" stroke="url(#reddit-to-breadcrumbs)" strokeWidth="8" strokeLinecap="round">
     <path d="M100 0V30C100 145 460 95 460 215V252Q460 277 488 277"/>
     <path d="M300 0V45C300 126 480 120 480 215V255Q480 277 494 277"/>
     <path d="M500 0V305"/>
     <path d="M700 0V45C700 126 520 120 520 215V255Q520 277 506 277"/>
     <path d="M900 0V30C900 145 540 95 540 215V252Q540 277 512 277"/>
    </g>
    <path d="M484 297L500 315L516 297" fill="none" stroke="#9b6739" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round"/>
   </svg>
   <div className={s.filterGate}><span>Filter carefully</span><strong>People who make the community better.</strong></div>
  </div>
 </div>
 <div className={s.community} id="breadcrumbs-community">
  <div className={s.brandArrival}>
   <Image className={s.mark} unoptimized src="/brand/breadcrumbs/mark.png" alt="Breadcrumbs bitten-bread logo with two crumbs" width={2048} height={1649}/>
   <h2>Breadcrumbs</h2>
   <p className={s.tagline}>Leave a trail &amp; help someone find their way</p>
   <span className={s.discordLabel}>A highly filtered Discord community</span>
  </div>
  <div className={s.communityThesis}><h3>The quality of the people makes people care about the community.</h3></div>
  <div className={s.revenue} id="breadcrumbs-growth">
   <span className={s.brownEyebrow}>The initial business model</span>
   <h3>Sponsors fund the next<br/>wave of community growth.</h3>
   <p className={s.revenueIntro}>A self-sustaining loop.</p>
   <div className={s.growthLoop} aria-label="A self-sustaining community growth loop">
    {[
     ['Quality members bring','more quality members.','People warmly welcoming new members into a close community.'],
     ['Enough members','brings sponsors.','Members and sponsors exchange funding and useful feedback.'],
     ['Sponsors grow the','marketing possibilities.','A megaphone carries invitations to more groups of people.'],
    ].map(([lead,strong,alt],i)=><div className={s.growthStep} key={lead}>
     <div className={s.growthIllustration}><Image unoptimized src={`/brand/revision-11/sponsor-step-${i+1}.webp`} width={724} height={724} alt={alt}/></div>
     <div className={s.growthCaption}><span>{String(i+1).padStart(2,'0')}</span><p>{lead}<br/><strong>{strong}</strong></p></div>
    </div>)}
   </div><p className={s.planNote}>Relevant sponsors and paid feedback<br/>{' '}fund the next wave of growth.</p>
  </div>
  <footer className={s.brandFooter}><p>Breadcrumbs</p><span>Leave a trail &amp; help someone find their way</span><a href="#breadcrumbs-strategy">Back to the growth plan <ArrowDown size={16}/></a></footer>
 </div>
</section>}
