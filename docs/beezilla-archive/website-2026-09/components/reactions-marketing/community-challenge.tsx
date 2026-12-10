import Image from 'next/image';
import {ArrowUp,ArrowDown,MessageSquare,Search,Home,Compass,Plus,ArrowUpRight} from 'lucide-react';
import {ChallengeTemplate} from './challenge-template';
import {TechBrushes} from './tech-brushes';
import {ROUNDS} from './content';
import s from './marketing-refresh.module.css';
export function CommunityChallenge(){return <section className={s.communityChallenge} id="community-challenges" aria-labelledby="community-challenge-title"><TechBrushes className={s.communityTraces}/>
 <header><span>Now it’s the community’s turn.</span><h2 id="community-challenge-title">We get the ball rolling.<br/><em>The community takes over.</em></h2></header>
 <div className={s.redditWindow} aria-label="Example subreddit with a community challenge button">
  <div className={s.redditToolbar}><strong><span>r/</span> reddit</strong><div><Search size={17}/>Search r/BestPromptGetsMade</div><span><Plus size={16}/>Create</span></div>
  <nav className={s.redditNav} aria-label="Example subreddit navigation"><span><Home size={17}/>Home</span><span><Compass size={17}/>Popular</span><small>YOUR COMMUNITIES</small><b>r/BestPromptGetsMade</b><span>Games</span><span>Science</span><span>Websites</span></nav>
  <div className={s.subredditBanner}><strong>r/BestPromptGetsMade</strong><span>Your comments shape what gets made.</span></div>
  <div className={s.subredditFeed}><div className={s.feedSort}>Best <span>New · Top</span></div><article><small>r/BestPromptGetsMade · Community challenge</small><h3>What should happen in our cow game next?</h3><Image unoptimized src="/brand/marketing-sequences/cow-01.png" width={1672} height={941} alt="The cow game before the community adds its next twist"/><div className={s.postActions}><span><ArrowUp size={18}/><ArrowDown size={18}/></span><span><MessageSquare size={18}/>Comments</span></div><blockquote><span>Top-voted comment</span>“Add UFOs that steal cows”</blockquote></article></div>
  <div className={s.communitySidebar}><div className={s.callout}>Start a round of your own<ArrowUpRight aria-hidden="true"/></div><ChallengeTemplate round={ROUNDS[0]}/><div className={s.sidebarRules}><strong>Community rules</strong><p>Bring a theme and starting inputs.</p><p>One comment, one prompt.</p><p>Credit the people who contribute.</p></div></div>
 </div>
 <p className={s.communityCaption}>Choose a theme. Copy the template. Feed the top-voted prompt into your AI.</p>
 </section>}
