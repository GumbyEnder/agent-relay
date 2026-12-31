'use client';

import Image from 'next/image';
import {
  BadgeCheck,
  Blocks,
  FileSearch,
  ListChecks,
  MessageSquare,
  Network,
  Pause,
  Play,
  ScanSearch,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { nameCandidates } from '@/lib/name-candidates';
import type { IterationNumber } from '@/lib/iteration-data';
import { ReviewSwitcher } from './review-switcher';
import styles from './experience.module.css';

type PreludeMode = 'signal' | 'archive' | 'darkroom';
type ProductSection =
  | 'benefits'
  | 'profession'
  | 'board'
  | 'orchestrator'
  | 'workflow';

const PRELUDE_BY_DIRECTION: Record<IterationNumber, PreludeMode> = {
  1: 'signal',
  2: 'archive',
  3: 'darkroom',
  4: 'signal',
  5: 'signal',
  6: 'archive',
  7: 'darkroom',
};

const DIRECTION_DETAILS: Record<
  IterationNumber,
  {
    name: string;
    code: string;
    order: ProductSection[];
    heroLead: string;
    heroSignal: string;
    heroSupport: string;
  }
> = {
  1: {
    name: 'Signal Divide',
    code: 'SIG',
    order: ['benefits', 'profession', 'orchestrator', 'board', 'workflow'],
    heroLead: 'One voice.',
    heroSignal: 'The whole hive.',
    heroSupport:
      'Talk to BeeZilla by voice. He’ll work out what you need, live.',
  },
  2: {
    name: 'Control Deck',
    code: 'CTL',
    order: ['board', 'benefits', 'profession', 'orchestrator', 'workflow'],
    heroLead: 'Tasks you can see.',
    heroSignal: 'From To Do to Done.',
    heroSupport: 'Scroll and watch each task move across the board.',
  },
  3: {
    name: 'Hive Core',
    code: 'HIVE',
    order: ['orchestrator', 'benefits', 'profession', 'board', 'workflow'],
    heroLead: 'You speak to the orchestrator.',
    heroSignal: 'He coordinates with the rest.',
    heroSupport:
      'BeeZilla sends your question to the right team and brings the answer back.',
  },
  4: {
    name: 'Guided Mission',
    code: 'PATH',
    order: ['benefits', 'orchestrator', 'profession', 'board', 'workflow'],
    heroLead: 'He breaks down the project.',
    heroSignal: 'You see every task.',
    heroSupport: 'He breaks the project into tasks you can see.',
  },
  5: {
    name: 'Human Seat',
    code: 'HUM',
    order: ['profession', 'benefits', 'board', 'orchestrator', 'workflow'],
    heroLead: 'You are already',
    heroSignal: 'the expert.',
    heroSupport: 'Let BeeZilla do the technical work.',
  },
  6: {
    name: 'Hex Atlas',
    code: 'ATLS',
    order: ['benefits', 'orchestrator', 'workflow', 'board', 'profession'],
    heroLead: 'Skills. Agents.',
    heroSignal: 'Pulled in for the job.',
    heroSupport: 'He builds the right team from the Hive.',
  },
  7: {
    name: 'Daybreak',
    code: 'DAY',
    order: ['benefits', 'board', 'profession', 'orchestrator', 'workflow'],
    heroLead: 'From confusion',
    heroSignal: 'to clarity.',
    heroSupport: 'One voice, one board, and work you can follow.',
  },
};

const ORCHESTRATOR_PATHS: Record<IterationNumber, string[]> = {
  1: [
    'M600 320L170 116',
    'M600 320L170 320',
    'M600 320L170 524',
    'M600 320L1030 116',
    'M600 320L1030 320',
    'M600 320L1030 524',
  ],
  2: [
    'M205 320H420V150H650',
    'M205 320H650',
    'M205 320H420V490H650',
    'M205 320H840V150H1050',
    'M205 320H1050',
    'M205 320H840V490H1050',
  ],
  3: [
    'M600 320L165 116',
    'M600 320L165 320',
    'M600 320L165 524',
    'M600 320L1035 116',
    'M600 320L1035 320',
    'M600 320L1035 524',
  ],
  4: [
    'M600 82V170L255 228',
    'M600 82V250L945 308',
    'M600 82V330L255 388',
    'M600 82V410L945 468',
    'M600 82V490L255 548',
    'M600 82V570L945 608',
  ],
  5: [
    'M225 320L510 104',
    'M225 320L720 104',
    'M225 320L930 212',
    'M225 320L930 428',
    'M225 320L720 536',
    'M225 320L510 536',
  ],
  6: [
    'M600 320L205 126',
    'M600 320L425 126',
    'M600 320L205 514',
    'M600 320L995 126',
    'M600 320L775 514',
    'M600 320L995 514',
  ],
  7: [
    'M995 320L155 92',
    'M995 320L155 182',
    'M995 320L155 272',
    'M995 320L155 368',
    'M995 320L155 458',
    'M995 320L155 548',
  ],
};

const NAMING_STAGES = [
  {
    label: 'Spelling & sound',
    copy: 'I wanted a name that could become a character.',
  },
  {
    label: 'Domain availability & price',
    copy: 'The obvious anthropomorphic names were already taken.',
  },
  {
    label: 'Preliminary trademark screen',
    copy: 'Many viable domains cost around $10,000. Others raised possible trademark conflicts.',
  },
  {
    label: 'Memorability',
    copy: 'I tested spelling, sound, domains, preliminary trademarks, and memory.',
  },
  {
    label: 'Character potential',
    copy: 'Thousands of passes later, one remained.',
  },
] as const;

const REJECTIONS = [
  'Anthropomorphic name taken',
  'Domain priced near $10,000',
  'Possible trademark conflict',
  'Hard to spell',
  'Hard to say',
  'Weak recall',
  'Keep searching',
] as const;

const VISUAL_STUDIES = [
  {
    src: '/brand/journey-v3/hands-antennae.jpg',
    label: 'Faces',
    detail: 'Expression, antennae, and proportion',
    crop: 'full',
  },
  {
    src: '/brand/journey-v3/gestures-hands.jpg',
    label: 'Hands',
    detail: 'Open gestures and working detail',
    crop: 'right',
  },
  {
    src: '/brand/journey-v3/movement.jpg',
    label: 'Gestures',
    detail: 'Carrying, helping, and motion',
    crop: 'full',
  },
  {
    src: '/brand/journey-v3/construction.jpg',
    label: 'Materials',
    detail: 'Shell, hand, and wing construction',
    crop: 'bottom',
  },
  {
    src: '/brand/journey-v3/expressions-materials.jpg',
    label: 'Expressions',
    detail: 'Face states built into the form',
    crop: 'right',
  },
  {
    src: '/brand/journey-v3/detail-system.jpg',
    label: 'Colour',
    detail: 'White, black, chrome, and signal yellow',
    crop: 'bottom',
  },
  {
    src: '/brand/journey-v3/behavior.jpg',
    label: 'Behaviour',
    detail: 'Useful poses with a clear purpose',
    crop: 'full',
  },
  {
    src: '/brand/journey-v3/final-materials.jpg',
    label: 'Finish',
    detail: 'Gloss, wing motion, and face construction',
    crop: 'left',
  },
] as const;

const EXPRESSIONS = [
  { label: 'Delighted', x: 1, y: 0 },
  { label: 'Thinking', x: 0, y: 1 },
  { label: 'Loading', x: 3, y: 1 },
  { label: 'Idea', x: 5, y: 1 },
  { label: 'Focused', x: 0, y: 2 },
  { label: 'Skeptical', x: 5, y: 2 },
  { label: 'On it', x: 4, y: 1 },
] as const;

const BENEFITS = [
  {
    title: 'Accessible.',
    copy: 'Talk to BeeZilla by voice. He’ll work out what you need, live.',
    tip: 'Live pushback, questions, and assumption checks before effort is wasted building.',
    icon: MessageSquare,
  },
  {
    title: 'Non-technical.',
    copy: 'He pulls in the best skills, agents, and orchestrations to get the job done.',
    tip: 'People can share workflows and agent teams with the Hive so others can borrow what works.',
    icon: Users,
  },
  {
    title: 'Followable.',
    copy: 'He’ll break down each step into tasks you can see.',
    tip: 'No hunting for skills or agent files. Everything stays available through the interface.',
    icon: ListChecks,
  },
] as const;

const SPECIALISTS = [
  { label: 'Research', icon: FileSearch },
  { label: 'Plan', icon: ScanSearch },
  { label: 'Build', icon: Blocks },
  { label: 'Review', icon: ShieldCheck },
  { label: 'Verify', icon: BadgeCheck },
  { label: 'Share', icon: Network },
] as const;

const PROFESSIONS = ['doctor', 'lawyer', 'founder', 'designer'] as const;

const PROFESSION_TILES = [
  { label: 'Doctor', icon: BadgeCheck },
  { label: 'Lawyer', icon: ShieldCheck },
  { label: 'Founder', icon: Network },
  { label: 'Designer', icon: Blocks },
] as const;

const WORKFLOW = [
  'You tell BeeZilla what you need by voice.',
  'He makes sure you’re building the right thing before anything is built.',
  'He organizes the idea and brings in the full context.',
  'He breaks the project into tasks on a Kanban board.',
  'He drafts a dedicated team of agents with the right skills from the Hive.',
  'He uses your existing subscriptions to do the work.',
  'He checks that the work was done correctly.',
  'Once you verify the result, he shares what worked with the Hive — never your project.',
] as const;

const BOARD_LANES = [
  { title: 'To Do', color: '#8b93a1' },
  { title: 'Ready', color: '#5088ff' },
  { title: 'Running', color: '#ffc400' },
  { title: 'Needs you', color: '#e28a27' },
  { title: 'Review', color: '#8558d9' },
  { title: 'Done', color: '#29b765' },
] as const;

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

function sectionProgress(element: HTMLElement | null) {
  if (!element) return 0;
  const bounds = element.getBoundingClientRect();
  const distance = Math.max(1, bounds.height - window.innerHeight);
  return clamp(-bounds.top / distance);
}

function subscribeToReducedMotion(callback: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function reducedMotionSnapshot() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function useReducedMotion() {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    reducedMotionSnapshot,
    () => false,
  );
}

function useProgress(
  ref: RefObject<HTMLElement | null>,
  property: string,
  threshold = 0.92,
) {
  const reducedMotion = useReducedMotion();
  const [resolved, setResolved] = useState(false);
  const [stage, setStage] = useState(0);

  useEffect(() => {
    let frame = 0;
    let lastResolved = false;
    let lastStage = 0;

    const update = () => {
      frame = 0;
      const progress = sectionProgress(ref.current);
      ref.current?.style.setProperty(property, String(progress));
      const nextResolved = progress >= threshold;
      const nextStage = Math.min(4, Math.floor(progress * 5));
      if (nextResolved !== lastResolved) {
        lastResolved = nextResolved;
        setResolved(nextResolved);
      }
      if (nextStage !== lastStage) {
        lastStage = nextStage;
        setStage(nextStage);
      }
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    frame = window.requestAnimationFrame(update);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [property, reducedMotion, ref, threshold]);

  return { resolved, stage };
}

function useReveal(ref: RefObject<HTMLElement | null>) {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    const target = ref.current;
    if (!target) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setRevealed(true);
      },
      { rootMargin: '0px 0px -18% 0px', threshold: 0.15 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [ref]);

  return revealed;
}

function HexButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className={styles.hexButton} href={href} data-qa="primary-cta">
      <span>{children}</span>
      <i aria-hidden="true" />
    </a>
  );
}

function Prologue({ mode }: { mode: PreludeMode }) {
  const copy = {
    signal: {
      eyebrow: 'Three proofs / one decision',
      note: 'Impact first. Evidence always visible.',
    },
    archive: {
      eyebrow: 'Every serious route kept on record',
      note: 'Readable evidence before the answer.',
    },
    darkroom: {
      eyebrow: 'The search began in the dark',
      note: 'Noise recedes. The signal earns the light.',
    },
  }[mode];

  return (
    <section className={styles.prologue} data-mode={mode} data-qa="prelude">
      <div className={styles.techBrush} aria-hidden="true" />
      <div className={styles.honeyField} aria-hidden="true" />
      <p className={styles.eyebrow}>{copy.eyebrow}</p>
      <div className={styles.prologueCopy}>
        <span>Thousands of names. One had to survive.</span>
        <h1>The right name has to survive the search.</h1>
        <p>
          I needed a name that could become a character: easy to say, hard to
          forget, and available to build on.
        </p>
        <HexButton href="#candidate-ledger">See the journey</HexButton>
      </div>
      <p className={styles.prologueNote}>{copy.note}</p>
    </section>
  );
}

function CandidateLedger({ mode }: { mode: PreludeMode }) {
  return (
    <section
      id="candidate-ledger"
      className={styles.candidateLedger}
      data-mode={mode}
      data-qa="name-journey"
      aria-labelledby="candidate-title"
    >
      <header>
        <span>01 / The naming search</span>
        <div>
          <h2 id="candidate-title">Every promising name stayed visible.</h2>
          <p>
            Each one was said aloud, written down, searched, screened, and
            tested again. This is the record before the result.
          </p>
        </div>
      </header>
      <ol className={styles.candidateGrid}>
        {nameCandidates.map((name, index) => (
          <li key={`${name}-${index}`} data-qa="candidate">
            <i>{String(index + 1).padStart(3, '0')}</i>
            <span>{name}</span>
          </li>
        ))}
      </ol>
      <footer>
        <span>One list.</span>
        <strong>Thousands of passes through it.</strong>
      </footer>
    </section>
  );
}

function NamingGauntlet({ mode }: { mode: PreludeMode }) {
  const sectionRef = useRef<HTMLElement>(null);
  const { resolved, stage } = useProgress(
    sectionRef,
    '--naming-progress',
    0.92,
  );

  return (
    <section
      ref={sectionRef}
      className={styles.namingGauntlet}
      data-mode={mode}
      data-qa="name-gauntlet"
    >
      <div className={styles.namingSticky}>
        <header className={styles.sceneHeader}>
          <span>01 / Five screens</span>
          <strong>Every pass removed more noise.</strong>
        </header>
        <div className={styles.gauntletTrack} aria-label="Five naming screens">
          {NAMING_STAGES.map((item, index) => (
            <article
              key={item.label}
              className={stage === index ? styles.activeStage : undefined}
            >
              <i>{String(index + 1).padStart(2, '0')}</i>
              <h3>{item.label}</h3>
              <p>{item.copy}</p>
            </article>
          ))}
        </div>
        <div className={styles.rejectionRail} aria-hidden="true">
          {REJECTIONS.map((reason) => (
            <span key={reason}>{reason}</span>
          ))}
        </div>
        <div className={styles.signalRail} aria-hidden="true">
          <i />
        </div>
        {resolved ? (
          <div
            className={styles.nameReveal}
            data-qa="name-reveal"
            aria-live="polite"
          >
            <span>The name</span>
            <h2>BeeZilla.net</h2>
            <p>A character built into the name. Highly memorable.</p>
            <small>
              Preliminary trademark screening is not legal clearance.
            </small>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ChosenReveal({ type }: { type: 'hero' | 'sheet' }) {
  const targetRef = useRef<HTMLDivElement>(null);
  const revealed = useReveal(targetRef);
  const isHero = type === 'hero';

  return (
    <div
      ref={targetRef}
      data-qa={isHero ? 'chosen-4k' : 'chosen-sheet'}
      className={`${styles.chosenReveal} ${isHero ? styles.chosenHero : styles.chosenSheet}`}
    >
      {revealed ? (
        <>
          <div className={styles.chosenCopy}>
            <span>{isHero ? 'Chosen identity' : 'The complete character'}</span>
            <h2>
              {isHero
                ? 'Memorable, expressive!'
                : 'One character. Every angle.'}
            </h2>
          </div>
          <Image
            src={
              isHero
                ? '/brand/chosen-4k.jpg'
                : '/brand/chosen-character-sheet.png'
            }
            alt={
              isHero
                ? 'The final chosen BeeZilla character portrait'
                : 'The complete chosen BeeZilla character sheet with front, side, back, and portrait views'
            }
            width={isHero ? 5504 : 1672}
            height={isHero ? 3072 : 941}
            sizes="100vw"
            unoptimized
          />
        </>
      ) : (
        <span className={styles.revealHold}>Final selection withheld</span>
      )}
    </div>
  );
}

function VisualJourney({ mode }: { mode: PreludeMode }) {
  const studies =
    mode === 'archive'
      ? [...VISUAL_STUDIES].slice(4).concat([...VISUAL_STUDIES].slice(0, 4))
      : mode === 'darkroom'
        ? [...VISUAL_STUDIES].reverse()
        : VISUAL_STUDIES;

  return (
    <section
      className={styles.visualJourney}
      data-mode={mode}
      data-qa="visual-journey"
    >
      <header className={styles.visualIntro}>
        <span>02 / The visual search</span>
        <h2>A name still needed a face.</h2>
        <p>
          Hands, gestures, faces, expressions, materials, and colour were tested
          as one system—not as decoration.
        </p>
      </header>
      <div className={styles.studyGrid}>
        {studies.map((study, index) => (
          <figure
            key={study.src}
            data-qa="visual-study"
            className={`${styles.studyPlate} ${styles[`crop${study.crop[0].toUpperCase()}${study.crop.slice(1)}`] ?? ''}`}
          >
            <div className={styles.studyImage}>
              <Image
                src={study.src}
                alt={`${study.label} study: ${study.detail}`}
                width={1920}
                height={1080}
                sizes="(max-width: 760px) 100vw, 50vw"
              />
            </div>
            <figcaption>
              <i>{String(index + 1).padStart(2, '0')}</i>
              <div>
                <strong>{study.label}</strong>
                <span>{study.detail}</span>
              </div>
              <small>Explored</small>
            </figcaption>
          </figure>
        ))}
      </div>
      <div className={styles.selectionBridge}>
        <span>Many credible directions.</span>
        <strong>One complete identity.</strong>
      </div>
      <ChosenReveal type="hero" />
      <ChosenReveal type="sheet" />
      <ExpressionSystem />
    </section>
  );
}

function ExpressionSystem() {
  return (
    <section
      className={styles.expressionSystem}
      data-qa="expression-journey"
      aria-labelledby="expression-title"
    >
      <header>
        <span>Expression system</span>
        <h2 id="expression-title">Memorable, expressive!</h2>
        <p>One face, built to stay clear while the feeling changes.</p>
      </header>
      <div className={styles.expressionStack}>
        {EXPRESSIONS.map((expression, index) => (
          <figure key={expression.label} data-qa="expression-frame">
            <span
              aria-hidden="true"
              style={
                {
                  '--face-x': `${(expression.x / 6) * 100}%`,
                  '--face-y': `${(expression.y / 2) * 100}%`,
                } as CSSProperties
              }
            />
            <figcaption>
              <i>{String(index + 1).padStart(2, '0')}</i>
              {expression.label}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

function ProductHero({ direction }: { direction: IterationNumber }) {
  const sectionRef = useRef<HTMLElement>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (direction !== 3 && direction !== 7) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const progress = reducedMotion ? 1 : sectionProgress(sectionRef.current);
      sectionRef.current?.style.setProperty(
        '--hero-progress',
        String(progress),
      );
      if (direction !== 7) return;
      sectionRef.current?.style.setProperty(
        '--clarity-left',
        `${54 - progress * 26}%`,
      );
      sectionRef.current?.style.setProperty(
        '--confusion-opacity',
        String(Math.max(0, 1 - progress * 1.35)),
      );
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    frame = window.requestAnimationFrame(update);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [direction, reducedMotion]);

  const detail = DIRECTION_DETAILS[direction];

  return (
    <section
      ref={sectionRef}
      className={styles.productHero}
      data-qa="website"
      data-section="hero"
      data-study-selected={direction === 1 ? 'hero-01' : undefined}
    >
      <div className={styles.heroStage}>
        <div className={styles.oldSide} data-qa="old-way">
          <div className={styles.heroMarker}>03 / The website</div>
          <p className={styles.heroMode}>The old way / Confusion</p>
          <p className={styles.oldHeadline}>
            Stop spending more time fixing than building.
          </p>
          <p className={styles.oldSupport}>
            AI can do more at once. Keeping track across context windows is the
            hard part.
          </p>
          <ul>
            <li>Technically complex setup</li>
            <li>Can’t do anything you don’t teach it</li>
            <li>Little clarity behind the scenes</li>
          </ul>
          <div className={styles.confusionNoise} aria-hidden="true">
            <span>WHICH MODEL?</span>
            <span>WHERE DID IT GO?</span>
            <span>WHO CHECKS THIS?</span>
            <span>WHAT HAPPENS NEXT?</span>
          </div>
        </div>
        <div className={styles.claritySide} data-qa="new-way">
          <p className={styles.heroMode}>The new way / Clarity</p>
          <div className={styles.clarityCopy}>
            <h2>
              {detail.heroLead}
              <span>{detail.heroSignal}</span>
            </h2>
            <p>{detail.heroSupport}</p>
            <div className={styles.heroAction}>
              <HexButton href={`#direction-${direction}-board`}>
                Show me the work
              </HexButton>
              <div className={styles.heroGestureRoute} aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
            </div>
          </div>
          <Image
            className={styles.heroCharacter}
            src="/brand/beezilla-pointing-white-v1.png"
            alt="BeeZilla points toward the control that opens the visible work"
            width={1204}
            height={1306}
            priority
            sizes="(max-width: 760px) 75vw, 42vw"
          />
          <div className={styles.heroMotif} aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className={styles.silverBrush} aria-hidden="true" />
        </div>
        <svg
          className={styles.hexBoundary}
          data-qa="hex-boundary"
          viewBox="0 0 96 1000"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d="M76 0V130L38 190V310L76 370V510L38 570V690L76 750V1000" />
          <path
            className={styles.boundaryAccent}
            d="M80 0V130L42 190V310L80 370V510L42 570V690L80 750V1000"
          />
          <polygon points="10,190 38,174 66,190 66,224 38,240 10,224" />
          <polygon points="10,570 38,554 66,570 66,604 38,620 10,604" />
        </svg>
      </div>
    </section>
  );
}

function BenefitsSection({ direction }: { direction: IterationNumber }) {
  return (
    <section
      className={styles.benefits}
      data-section="benefits"
      data-study-selected={direction === 1 ? 'benefits-02' : undefined}
      aria-labelledby={`benefits-${direction}`}
    >
      <div className={styles.sectionShell}>
        <header className={styles.sectionIntro}>
          <span>From confusion to clarity.</span>
          <h2 id={`benefits-${direction}`}>
            Accessible. Non-technical. Followable.
          </h2>
        </header>
        <div className={styles.benefitGrid}>
          {BENEFITS.map((benefit, index) => {
            const Icon = benefit.icon;
            return (
              <article
                key={benefit.title}
                style={{ '--benefit': index } as CSSProperties}
              >
                <div className={styles.trueHex} aria-hidden="true">
                  <Icon />
                </div>
                <span>{String(index + 1).padStart(2, '0')}</span>
                <h3>{benefit.title}</h3>
                <p>{benefit.copy}</p>
                <details className={styles.benefitDetail}>
                  <summary
                    aria-label={`Why ${benefit.title.replace('.', '')} matters`}
                  >
                    Why?
                  </summary>
                  <p>{benefit.tip}</p>
                </details>
              </article>
            );
          })}
        </div>
        <p className={styles.subscriptionProof}>
          <BadgeCheck aria-hidden="true" />
          Works with your existing Codex or Claude Code subscription.
        </p>
      </div>
    </section>
  );
}

function ProfessionSection({ direction }: { direction: IterationNumber }) {
  const sectionRef = useRef<HTMLElement>(null);
  const reducedMotion = useReducedMotion();
  const [profession, setProfession] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const target = sectionRef.current;
    if (!target) return;
    let intersecting = false;
    const sync = () => setInView(intersecting && !document.hidden);
    const observer = new IntersectionObserver(
      ([entry]) => {
        intersecting = Boolean(entry?.isIntersecting);
        sync();
      },
      { threshold: 0.1 },
    );
    observer.observe(target);
    document.addEventListener('visibilitychange', sync);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  useEffect(() => {
    if (reducedMotion || !playing || !inView) return;
    if (direction === 5) {
      let frame = 0;
      const update = () => {
        frame = 0;
        const progress = sectionProgress(sectionRef.current);
        setProfession(
          Math.min(
            PROFESSIONS.length - 1,
            Math.floor(progress * PROFESSIONS.length),
          ),
        );
      };
      const schedule = () => {
        if (!frame) frame = window.requestAnimationFrame(update);
      };
      frame = window.requestAnimationFrame(update);
      window.addEventListener('scroll', schedule, { passive: true });
      window.addEventListener('resize', schedule);
      return () => {
        window.removeEventListener('scroll', schedule);
        window.removeEventListener('resize', schedule);
        if (frame) window.cancelAnimationFrame(frame);
      };
    }
    const timer = window.setInterval(
      () => setProfession((current) => (current + 1) % PROFESSIONS.length),
      1900,
    );
    return () => window.clearInterval(timer);
  }, [direction, inView, playing, reducedMotion]);

  return (
    <section
      ref={sectionRef}
      className={styles.profession}
      data-section="profession"
      data-study-selected={direction === 1 ? 'profession-05' : undefined}
      aria-labelledby={`profession-${direction}`}
    >
      <div className={styles.professionFrame}>
        <h2 id={`profession-${direction}`}>
          You’re already a <strong>{PROFESSIONS[profession]}</strong>
          <em> — let BeeZilla do the technical work.</em>
        </h2>
        <button
          type="button"
          onClick={() => {
            if (reducedMotion) {
              setProfession((current) => (current + 1) % PROFESSIONS.length);
            } else {
              setPlaying((current) => !current);
            }
          }}
          aria-label={
            reducedMotion
              ? 'Show the next profession'
              : playing
                ? 'Pause profession rotation'
                : 'Play profession rotation'
          }
        >
          {reducedMotion ? (
            <span aria-hidden="true">→</span>
          ) : playing ? (
            <Pause />
          ) : (
            <Play />
          )}
        </button>
      </div>
      {direction === 1 ? (
        <div className={styles.professionConstellation} aria-hidden="true">
          <div className={styles.professionTiles}>
            {PROFESSION_TILES.map((role, index) => {
              const Icon = role.icon;
              return (
                <div
                  className={
                    index === profession ? styles.activeRole : undefined
                  }
                  key={role.label}
                >
                  <Icon />
                  <strong>{role.label}</strong>
                </div>
              );
            })}
          </div>
          <div className={styles.professionSelector}>
            <i />
          </div>
          <Image
            className={styles.professionCharacter}
            src="/brand/beezilla-pointing-white-v1.png"
            alt=""
            width={1204}
            height={1306}
            sizes="34vw"
          />
        </div>
      ) : null}
    </section>
  );
}

function OrchestratorSection({ direction }: { direction: IterationNumber }) {
  return (
    <section
      className={styles.orchestrator}
      data-qa="orchestrator"
      data-section="orchestrator"
      data-study-selected={direction === 1 ? 'orchestrator-02' : undefined}
      aria-labelledby={`orchestrator-${direction}`}
    >
      <div className={styles.sectionShell}>
        <header className={styles.orchestratorIntro}>
          <span>One orchestrator agent.</span>
          <h2 id={`orchestrator-${direction}`}>
            You speak to the orchestrator. He coordinates with the rest.
          </h2>
          <p>
            Like an executive assistant above the Hive, BeeZilla decides which
            team your question belongs to, asks the best-equipped specialist,
            and relays the answer back to you.
          </p>
        </header>
        <div className={styles.hiveMap} data-topology={direction}>
          <aside className={styles.requestRail} aria-hidden="true">
            <span>You ask by voice</span>
            <i />
          </aside>
          <svg
            viewBox="0 0 1200 640"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <g>
              {ORCHESTRATOR_PATHS[direction].map((path) => (
                <path key={path} d={path} />
              ))}
            </g>
          </svg>
          <div className={`${styles.hiveNode} ${styles.hiveCore}`}>
            <span>BeeZilla</span>
            <strong>Orchestrator</strong>
          </div>
          {SPECIALISTS.map((specialist, index) => {
            const Icon = specialist.icon;
            return (
              <div
                className={styles.hiveNode}
                data-qa="specialist"
                style={{ '--node': index } as CSSProperties}
                key={specialist.label}
              >
                <Icon aria-hidden="true" />
                <strong>{specialist.label}</strong>
              </div>
            );
          })}
          <aside className={styles.verifiedResult}>
            <BadgeCheck aria-hidden="true" />
            <strong>Answer relayed to you</strong>
          </aside>
        </div>
      </div>
    </section>
  );
}

function BoardSection({ direction }: { direction: IterationNumber }) {
  const sectionRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const [activeLane, setActiveLane] = useState(0);

  useEffect(() => {
    let frame = 0;
    let lastLane = 0;
    const update = () => {
      frame = 0;
      const progress = reducedMotion ? 1 : sectionProgress(sectionRef.current);
      const viewport = viewportRef.current;
      const canvas = canvasRef.current;
      const shift =
        viewport && canvas
          ? progress * Math.max(0, canvas.scrollWidth - viewport.clientWidth)
          : 0;
      sectionRef.current?.style.setProperty('--board-shift', `${shift}px`);
      sectionRef.current?.style.setProperty(
        '--board-progress',
        String(progress),
      );
      const lane = reducedMotion ? 5 : Math.min(5, Math.round(progress * 5));
      const cardProgress =
        direction === 4 && !reducedMotion ? lane / 5 : progress;
      const mobileBoard = Boolean(viewport && viewport.clientWidth <= 760);
      const laneElements = canvas
        ? Array.from(
            canvas.querySelectorAll<HTMLElement>('[data-qa="board-lane"]'),
          )
        : [];
      const movingCard = canvas?.querySelector<HTMLElement>(
        '[data-qa="moving-card"]',
      );
      const firstLane = laneElements.at(0);
      const lastBoardLane = laneElements.at(-1);
      const selectedCardLeft =
        direction === 1 && firstLane && lastBoardLane && movingCard
          ? firstLane.offsetLeft +
            firstLane.offsetWidth / 2 +
            cardProgress *
              Math.max(
                0,
                lastBoardLane.offsetLeft +
                  lastBoardLane.offsetWidth / 2 -
                  firstLane.offsetLeft -
                  firstLane.offsetWidth / 2,
              ) -
            movingCard.offsetWidth / 2
          : null;
      const cardLeft =
        selectedCardLeft !== null
          ? `${selectedCardLeft}px`
          : direction === 2 && viewport
            ? `${shift + viewport.clientWidth * 0.5}px`
            : direction === 6 && mobileBoard && viewport
              ? `${shift + viewport.clientWidth * 0.5}px`
              : `${2 + cardProgress * 82}%`;
      sectionRef.current?.style.setProperty('--card-left', cardLeft);
      sectionRef.current?.style.setProperty(
        '--card-left-b',
        direction === 6 && mobileBoard && viewport
          ? `${shift + viewport.clientWidth * 0.76}px`
          : `${2 + clamp(progress * 1.08 + 0.16) * 82}%`,
      );
      sectionRef.current?.style.setProperty(
        '--card-left-c',
        direction === 6 && mobileBoard && viewport
          ? `${shift + viewport.clientWidth * 0.24}px`
          : `${2 + clamp(progress * 1.12 - 0.16) * 82}%`,
      );
      sectionRef.current?.style.setProperty(
        '--board-reveal',
        `${Math.round(42 + progress * 58)}%`,
      );
      if (lane !== lastLane) {
        lastLane = lane;
        setActiveLane(lane);
      }
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    frame = window.requestAnimationFrame(update);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [direction, reducedMotion]);

  const motion =
    direction === 2
      ? 'camera-pan'
      : direction === 4
        ? 'lane-snap'
        : direction === 6
          ? 'multi-card'
          : direction === 7
            ? 'light-wipe'
            : 'single-card';

  return (
    <section
      ref={sectionRef}
      id={`direction-${direction}-board`}
      className={styles.boardScroll}
      data-qa="board-scene"
      data-section="board"
      data-study-selected={direction === 1 ? 'kanban-02' : undefined}
      data-motion={motion}
      aria-labelledby={`board-${direction}`}
    >
      <div className={styles.boardSticky} data-qa="board-sticky">
        <header className={styles.boardIntro}>
          <span>Watch the work move.</span>
          <h2 id={`board-${direction}`}>
            BeeZilla turns each task into cards you can follow.
          </h2>
          <p>Scroll to move the work from To Do to Done.</p>
        </header>
        <div ref={viewportRef} className={styles.boardViewport}>
          <div
            ref={canvasRef}
            className={styles.boardCanvas}
            data-qa="board-track"
          >
            <header className={styles.boardChrome}>
              <span>FROM TO DO TO DONE</span>
              <i />
              <b>{BOARD_LANES[activeLane].title}</b>
            </header>
            <div className={styles.boardColumns}>
              {BOARD_LANES.map((lane, index) => (
                <section
                  key={lane.title}
                  data-qa="board-lane"
                  className={
                    index === activeLane ? styles.currentLane : undefined
                  }
                  style={{ '--lane-color': lane.color } as CSSProperties}
                >
                  <header>
                    <i />
                    <strong>{lane.title}</strong>
                    <span>0{index + 1}</span>
                  </header>
                  <div className={styles.ghostCard}>
                    <span />
                    <span />
                  </div>
                </section>
              ))}
            </div>
            <article
              className={styles.movingCard}
              data-qa="moving-card"
              style={{ '--active-lane': activeLane } as CSSProperties}
            >
              <small>
                {activeLane === 5 ? 'Verified by you' : 'BeeZilla working'}
              </small>
              <h3>Break the project into tasks</h3>
              <footer>
                <span />
                <span />
                <b>{activeLane + 1} / 6</b>
              </footer>
            </article>
            {direction === 6 ? (
              <>
                <article
                  className={`${styles.movingCard} ${styles.secondaryCard}`}
                >
                  <small>Context</small>
                  <h3>Bring in the full context</h3>
                  <footer>
                    <span />
                    <span />
                    <b>2 / 6</b>
                  </footer>
                </article>
                <article
                  className={`${styles.movingCard} ${styles.tertiaryCard}`}
                >
                  <small>Verification</small>
                  <h3>Check the work was done correctly</h3>
                  <footer>
                    <span />
                    <span />
                    <b>5 / 6</b>
                  </footer>
                </article>
              </>
            ) : null}
          </div>
          {direction === 1 ? (
            <Image
              className={styles.boardGuide}
              src="/brand/beezilla-pointing-white-v1.png"
              alt="BeeZilla points to the task moving across the board"
              width={1204}
              height={1306}
              sizes="24vw"
            />
          ) : null}
        </div>
        <div className={styles.boardMeter} aria-hidden="true">
          <i />
        </div>
      </div>
    </section>
  );
}

function WorkflowSection({ direction }: { direction: IterationNumber }) {
  return (
    <section
      className={styles.workflow}
      data-section="workflow"
      data-study-selected={direction === 1 ? 'workflow-11' : undefined}
      aria-labelledby={`workflow-${direction}`}
    >
      <div className={styles.sectionShell}>
        <header className={styles.sectionIntro}>
          <h2 id={`workflow-${direction}`}>How BeeZilla works.</h2>
        </header>
        <div className={styles.workflowStage}>
          {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- preserves list semantics in WebKit when markers are visually removed */}
          <ol className={styles.workflowGrid} role="list">
            {WORKFLOW.map((step, index) => (
              <li
                key={step}
                data-qa="workflow-step"
                style={{ '--step': index } as CSSProperties}
              >
                <i aria-hidden="true">{String(index + 1).padStart(2, '0')}</i>
                <p>{step}</p>
              </li>
            ))}
          </ol>
          <div className={styles.workflowHandoff} aria-hidden="true">
            <i />
          </div>
        </div>
      </div>
    </section>
  );
}

function ClosingSection({ direction }: { direction: IterationNumber }) {
  return (
    <footer
      className={styles.productFooter}
      data-section="closing"
      data-qa="closing"
      data-study-selected={direction === 1 ? 'closing-03' : undefined}
    >
      <div className={styles.closingDark}>
        <h2>One voice. The whole hive.</h2>
        <p>Use your existing Codex or Claude Code subscription.</p>
      </div>
      <div className={styles.closingLight}>
        <div className={styles.closingAction}>
          <HexButton href={`#direction-${direction}-board`}>
            Watch the work
          </HexButton>
          <i aria-hidden="true" />
        </div>
        <Image
          className={styles.closingCharacter}
          src="/brand/beezilla-pointing-white-v1.png"
          alt="BeeZilla points toward the final call to action"
          width={1204}
          height={1306}
          sizes="(max-width: 760px) 72vw, 34vw"
        />
        <a className={styles.returnLink} href="#iteration-top">
          Return to the beginning ↑
        </a>
      </div>
      <div className={styles.closingSeam} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </footer>
  );
}

function ProductDirection({ direction }: { direction: IterationNumber }) {
  const detail = DIRECTION_DETAILS[direction];
  let directionBody: ReactNode;

  switch (direction) {
    case 2:
      directionBody = (
        <>
          <div className={styles.controlOpening} data-layout="control-opening">
            <ProductHero direction={direction} />
            <BoardSection direction={direction} />
          </div>
          <BenefitsSection direction={direction} />
          <ProfessionSection direction={direction} />
          <OrchestratorSection direction={direction} />
          <WorkflowSection direction={direction} />
        </>
      );
      break;
    case 3:
      directionBody = (
        <>
          <div className={styles.coreOpening} data-layout="core-opening">
            <ProductHero direction={direction} />
            <OrchestratorSection direction={direction} />
          </div>
          <BenefitsSection direction={direction} />
          <ProfessionSection direction={direction} />
          <BoardSection direction={direction} />
          <WorkflowSection direction={direction} />
        </>
      );
      break;
    case 4:
      directionBody = (
        <div className={styles.missionRail} data-layout="mission-rail">
          <ProductHero direction={direction} />
          <BenefitsSection direction={direction} />
          <OrchestratorSection direction={direction} />
          <ProfessionSection direction={direction} />
          <BoardSection direction={direction} />
          <WorkflowSection direction={direction} />
        </div>
      );
      break;
    case 5:
      directionBody = (
        <>
          <div className={styles.humanOpening} data-layout="human-opening">
            <ProductHero direction={direction} />
            <div className={styles.humanRoleRail} aria-hidden="true">
              {PROFESSIONS.slice(0, 4).map((role, index) => (
                <span key={role} data-active={index === 0 ? '' : undefined}>
                  {role}
                </span>
              ))}
            </div>
            <ProfessionSection direction={direction} />
          </div>
          <BenefitsSection direction={direction} />
          <BoardSection direction={direction} />
          <OrchestratorSection direction={direction} />
          <WorkflowSection direction={direction} />
        </>
      );
      break;
    case 6:
      directionBody = (
        <>
          <ProductHero direction={direction} />
          <div className={styles.atlasSystem} data-layout="atlas-system">
            <BenefitsSection direction={direction} />
            <OrchestratorSection direction={direction} />
          </div>
          <WorkflowSection direction={direction} />
          <BoardSection direction={direction} />
          <ProfessionSection direction={direction} />
        </>
      );
      break;
    case 7:
      directionBody = (
        <div
          className={styles.daybreakSequence}
          data-layout="daybreak-sequence"
        >
          <ProductHero direction={direction} />
          <BenefitsSection direction={direction} />
          <BoardSection direction={direction} />
          <ProfessionSection direction={direction} />
          <OrchestratorSection direction={direction} />
          <WorkflowSection direction={direction} />
        </div>
      );
      break;
    default:
      directionBody = (
        <>
          <ProductHero direction={direction} />
          <BenefitsSection direction={direction} />
          <ProfessionSection direction={direction} />
          <OrchestratorSection direction={direction} />
          <BoardSection direction={direction} />
          <WorkflowSection direction={direction} />
        </>
      );
  }

  return (
    <div
      className={`${styles.product} ${styles[`direction${direction}`]}`}
      data-direction={direction}
      data-direction-code={detail.code}
      data-section-order={['hero', ...detail.order, 'closing'].join('-')}
    >
      {directionBody}
      <ClosingSection direction={direction} />
    </div>
  );
}

export function Experience({ direction }: { direction: IterationNumber }) {
  const mode = PRELUDE_BY_DIRECTION[direction];

  return (
    <main
      id="iteration-top"
      className={`${styles.experience} ${styles[`prelude${mode[0].toUpperCase()}${mode.slice(1)}`]}`}
      data-prelude={mode}
    >
      <a className={styles.skipLink} href="#candidate-ledger">
        Skip to the journey
      </a>
      <ReviewSwitcher current={direction} />
      <Prologue mode={mode} />
      <CandidateLedger mode={mode} />
      <NamingGauntlet mode={mode} />
      <VisualJourney mode={mode} />
      <ProductDirection direction={direction} />
    </main>
  );
}
