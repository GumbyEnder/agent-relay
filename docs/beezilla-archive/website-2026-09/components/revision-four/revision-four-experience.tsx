'use client';

import Image from 'next/image';
import { Pause, Play } from 'lucide-react';
import type { CSSProperties, RefObject } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { nameCandidates } from '@/lib/name-candidates';
import {
  benefits,
  boardLanes,
  expressionFrames,
  journeyBoards,
  journeyDirections,
  namingTruths,
  oldWayProblems,
  professions,
  specialists,
  workflow,
  type JourneyDirection,
  type SiteDirection,
} from '@/lib/revision-four-data';
import { ReviewSwitcher } from '@/components/iterations/review-switcher';
import { JourneyReviewSwitcher } from './journey-review-switcher';
import styles from './revision-four.module.css';

type ReviewMode = 'site' | 'journey' | 'none';

type StyleVariables = CSSProperties & Record<`--${string}`, string | number>;

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

function progressFor(element: HTMLElement | null) {
  if (!element) return 0;
  const bounds = element.getBoundingClientRect();
  return clamp(-bounds.top / Math.max(1, bounds.height - window.innerHeight));
}

function subscribeToReducedMotion(callback: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function reducedMotionSnapshot() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function useScrollProgress(
  ref: RefObject<HTMLElement | null>,
  property: string,
  threshold = 0.92,
) {
  const reducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    reducedMotionSnapshot,
    () => false,
  );
  const [progress, setProgress] = useState(0);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    let frame = 0;
    let previous = -1;
    let previousResolved = false;

    const update = () => {
      frame = 0;
      const next = progressFor(ref.current);
      ref.current?.style.setProperty(property, String(next));
      if (Math.abs(next - previous) > 0.002) {
        previous = next;
        setProgress(next);
      }
      const nextResolved = next >= threshold;
      if (nextResolved !== previousResolved) {
        previousResolved = nextResolved;
        setResolved(nextResolved);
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

  return { progress, resolved, reducedMotion };
}

function TechnicalBrush({ dark = false }: { dark?: boolean }) {
  return (
    <svg
      className={styles.technicalBrush}
      viewBox="0 0 920 180"
      preserveAspectRatio="none"
      aria-hidden="true"
      data-dark={dark || undefined}
    >
      <path d="M0 42h118l26 26h164l34 34h196l28-28h124l38 38h212" />
      <path d="M0 112h188l26-26h190l24 24h218l34-34h240" />
      <circle cx="144" cy="68" r="4" />
      <circle cx="428" cy="110" r="4" />
      <circle cx="680" cy="76" r="4" />
    </svg>
  );
}

function JourneyPrologue({ journey }: { journey: JourneyDirection }) {
  const detail = journeyDirections.find((item) => item.id === journey)!;

  return (
    <section className={styles.prologue} aria-labelledby="journey-title">
      <TechnicalBrush dark />
      <div className={styles.prologueCode}>NEW {journey.toUpperCase()}</div>
      <div className={styles.prologueCopy}>
        <p>The work before the answer.</p>
        <h1 id="journey-title">The new journey started with a new name.</h1>
        <a className={styles.chamferButton} href="#names">
          Begin the journey <span aria-hidden="true">↓</span>
        </a>
      </div>
      <div className={styles.prologueOrder} aria-label="Presentation order">
        <span>01 / Name</span>
        <span>02 / Character</span>
        <span>03 / Website</span>
      </div>
      <span className={styles.prologueName}>{detail.title}</span>
    </section>
  );
}

function CandidateField({ journey }: { journey: JourneyDirection }) {
  return (
    <div className={styles.candidateField} data-mode={journey} data-qa="candidate-field" aria-hidden="true">
      {nameCandidates.map((name, index) => (
        <span
          key={`${name}-${index}`}
          style={
            {
              '--candidate': index,
              '--column': index % 8,
              '--row': Math.floor(index / 8),
            } as StyleVariables
          }
        >
          <i>{String(index + 1).padStart(3, '0')}</i>
          {name}
        </span>
      ))}
    </div>
  );
}

function NamingJourney({
  journey,
  resolved,
}: {
  journey: JourneyDirection;
  resolved: boolean;
}) {
  return (
    <div className={styles.namingSticky} data-mode={journey}>
      <header className={styles.chapterHeader}>
        <span>01 / Finding the name</span>
        <strong>Hundreds shown. Thousands tested.</strong>
      </header>

      <CandidateField journey={journey} />

      <div className={styles.nameGateSequence}>
        {namingTruths.map((truth, index) => (
          <article
            key={truth.marker}
            style={
              {
                '--gate': index,
                '--gate-start': 0.08 + index * 0.155,
                '--gate-end': 0.27 + index * 0.155,
              } as StyleVariables
            }
          >
            <i>{truth.marker}</i>
            <h2>{truth.title}</h2>
            <p>{truth.body}</p>
          </article>
        ))}
      </div>

      <div className={styles.nameAperture} aria-hidden="true">
        <span />
      </div>

      {journey === 'c' ? <div className={styles.searchBeam} aria-hidden="true" /> : null}

      {resolved ? (
        <div className={styles.nameReveal} aria-live="polite">
          <span>The noise clears.</span>
          <h2>BeeZilla.net</h2>
          <p>Highly memorable.</p>
        </div>
      ) : null}

      <div className={styles.progressTrack} aria-hidden="true">
        <i />
      </div>
    </div>
  );
}

function VisualJourney({
  journey,
  resolved,
}: {
  journey: JourneyDirection;
  resolved: boolean;
}) {
  return (
    <div className={styles.visualSticky} data-mode={journey}>
      <header className={styles.chapterHeader}>
        <span>02 / Finding the character</span>
        <strong>A name still needed a face.</strong>
      </header>

      <div className={styles.visualBoardStack}>
        {journeyBoards.map((board, index) => {
          const enter = 0.025 + index * 0.068;
          const exit = enter + 0.13;
          return (
            <figure
              key={board.src}
              className={styles.visualBoard}
              style={
                {
                  '--board': index,
                  '--enter': enter,
                  '--exit': exit,
                } as StyleVariables
              }
            >
              <div className={styles.boardMatte}>
                <Image
                  src={board.src}
                  alt={`Earlier identity study ${String(index + 1).padStart(2, '0')}: ${board.label}`}
                  width={1920}
                  height={1080}
                  sizes="(max-width: 700px) 94vw, 74vw"
                />
              </div>
              <figcaption>
                <i>{String(index + 1).padStart(2, '0')}</i>
                <strong>{board.label}</strong>
                <span>Direction explored</span>
              </figcaption>
            </figure>
          );
        })}
      </div>

      <div className={styles.visualWords} aria-hidden="true">
        <span>Hands</span>
        <span>Gestures</span>
        <span>Faces</span>
        <span>Expressions</span>
        <span>Materials</span>
        <span>Colour</span>
      </div>

      {journey === 'c' ? <div className={styles.darkroomShutter} aria-hidden="true" /> : null}

      {resolved ? (
        <div className={styles.identityReveal} aria-live="polite">
          <figure className={styles.finalFourK}>
            <Image
              src="/brand/chosen-4k-plain-v1.png"
              alt="The selected character in the final full-resolution portrait"
              width={1678}
              height={937}
              sizes="100vw"
              priority={false}
            />
            <figcaption>
              <span>Many credible directions.</span>
              <strong>One complete identity.</strong>
            </figcaption>
          </figure>
          <figure className={styles.finalSheet}>
            <Image
              src="/brand/chosen-character-sheet-plain-v1.png"
              alt="The selected character sheet with front, side, rear, and portrait views"
              width={1672}
              height={941}
              sizes="100vw"
            />
            <figcaption>
              <span>Approachable without being childish.</span>
              <strong>Memorable, expressive!</strong>
            </figcaption>
          </figure>
        </div>
      ) : null}

      <div className={styles.progressTrack} aria-hidden="true">
        <i />
      </div>
    </div>
  );
}

function ExpressionSystem() {
  return (
    <section className={styles.expressionSection} aria-labelledby="expression-title">
      <div className={styles.sectionFrame}>
        <p className={styles.eyebrow}>The expression system</p>
        <h2 id="expression-title">Memorable, expressive!</h2>
        <div className={styles.expressionRail}>
          {expressionFrames.map((frame, index) => (
            <figure key={frame.label}>
              <span
                aria-hidden="true"
                style={
                  {
                    '--face-x': `${(frame.x / 6) * 100}%`,
                    '--face-y': `${(frame.y / 2) * 100}%`,
                  } as StyleVariables
                }
              />
              <figcaption>
                <i>{String(index + 1).padStart(2, '0')}</i>
                {frame.label}
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}

function ProductHero({ direction }: { direction: SiteDirection }) {
  return (
    <>
      <section className={styles.websiteThreshold} aria-label="The website begins">
        <span>03 / The website</span>
        <i />
      </section>
      <section className={styles.productHero} data-direction={direction} aria-labelledby="site-title">
        <div className={styles.oldWay}>
          <p className={styles.wayLabel}>The old way / Confusion</p>
          <svg className={styles.confusionLines} viewBox="0 0 620 820" aria-hidden="true">
            <path d="M-20 90C180 10 158 280 358 150S620 80 516 300 180 220 264 458 590 356 476 620 120 540 198 790" />
            <path d="M84 -20C20 164 294 92 216 290S8 432 184 520 518 458 416 820" />
            <path d="M570 24C410 130 602 218 398 322S128 274 86 468 344 604 126 742" />
            <circle cx="358" cy="150" r="5" />
            <circle cx="184" cy="520" r="5" />
            <circle cx="476" cy="620" r="5" />
          </svg>
          <h2>Too much to keep track of.</h2>
          <div className={styles.confusionCloud} aria-hidden="true">
            {oldWayProblems.map((problem) => <span key={problem}>{problem}</span>)}
          </div>
        </div>
        <div className={styles.heroSeam} aria-hidden="true">
          {Array.from({ length: 13 }, (_, index) => (
            <i key={index} style={{ '--seam-index': index } as StyleVariables} />
          ))}
        </div>
        <div className={styles.newWay}>
          <TechnicalBrush />
          <p className={styles.wayLabel}>The new way / Clarity</p>
          <div className={styles.heroCopy}>
            <span>Meet BeeZilla</span>
            <h1 id="site-title">
              One orchestrator.
              <strong>The whole Hive.</strong>
            </h1>
            <p>
              Talk to BeeZilla by voice. He keeps the overview, finds the right people and workflows, and brings one clear answer back.
            </p>
            <a className={`${styles.chamferButton} ${styles.heroButton}`} href="#benefits">
              See how it works <span aria-hidden="true">↓</span>
            </a>
          </div>
          <Image
            className={styles.heroCharacter}
            src="/brand/beezilla-pointing-cutout-v1.png"
            alt="BeeZilla points toward the control that continues into the new way"
            width={1204}
            height={1306}
            sizes="(max-width: 800px) 70vw, 43vw"
          />
        </div>
      </section>
    </>
  );
}

function BenefitSection() {
  return (
    <section id="benefits" className={styles.benefitSection} aria-labelledby="benefits-title">
      <div className={styles.sectionFrame}>
        <div className={styles.sectionHeading}>
          <p className={styles.eyebrow}>A clearer way to work</p>
          <h2 id="benefits-title">Accessible. Non-technical. Followable.</h2>
        </div>
        <div className={styles.benefitGrid}>
          {benefits.map((benefit, index) => {
            const Icon = benefit.icon;
            return (
              <details key={benefit.title} open={index === 0}>
                <summary>
                  <span className={styles.trueHex} aria-hidden="true"><Icon /></span>
                  <span>
                    <strong>{benefit.title}</strong>
                    {benefit.line}
                  </span>
                  <i aria-hidden="true">+</i>
                </summary>
                <p>{benefit.detail}</p>
              </details>
            );
          })}
        </div>
        <p className={styles.subscriptionLine}>Works with your existing Codex or Claude Code subscription.</p>
      </div>
    </section>
  );
}

function ProfessionSection() {
  const reducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    reducedMotionSnapshot,
    () => false,
  );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (!playing || reducedMotion) return;
    const timer = window.setInterval(
      () => setIndex((current) => (current + 1) % professions.length),
      1800,
    );
    return () => window.clearInterval(timer);
  }, [playing, reducedMotion]);

  return (
    <section className={styles.professionSection} aria-labelledby="profession-title">
      <TechnicalBrush dark />
      <div className={styles.sectionFrame}>
        <p className={styles.eyebrow}>Keep your judgment</p>
        <div className={styles.professionSentence}>
          <h2 id="profession-title">
            You&apos;re already a <strong aria-live="polite">{professions[index]}</strong>
            <span>—let BeeZilla do the technical work.</span>
          </h2>
          <button
            type="button"
            className={styles.hexControl}
            onClick={() => {
              if (reducedMotion) setIndex((current) => (current + 1) % professions.length);
              else setPlaying((current) => !current);
            }}
            aria-label={
              reducedMotion
                ? 'Show the next profession'
                : playing
                  ? 'Pause profession changes'
                  : 'Resume profession changes'
            }
          >
            {playing && !reducedMotion ? <Pause /> : <Play />}
          </button>
        </div>
      </div>
    </section>
  );
}

function OrchestratorSection() {
  return (
    <section className={styles.orchestratorSection} aria-labelledby="orchestrator-title">
      <div className={styles.sectionFrame}>
        <div className={styles.sectionHeading}>
          <p className={styles.eyebrow}>One orchestrator above the Hive</p>
          <h2 id="orchestrator-title">You speak to the orchestrator. He coordinates with the rest.</h2>
          <p className={styles.sectionIntro}>
            Humans already solved this with the executive assistant. One person keeps the overview, sends work to the right specialists, and brings the answer back.
          </p>
        </div>
        <figure className={styles.orchestratorMap}>
          <figcaption className={styles.visuallyHidden}>
            One request goes to BeeZilla, who routes work to the right specialist agents and returns one clear answer.
          </figcaption>
          <svg viewBox="0 0 1100 680" aria-hidden="true">
            <g>
              <path d="M152 340H366" />
              <path d="M734 340H948" />
              <path d="M472 272L306 130" />
              <path d="M628 272L794 130" />
              <path d="M472 408L306 550" />
              <path d="M628 408L794 550" />
            </g>
            {[['152','340'],['366','340'],['734','340'],['948','340'],['306','130'],['794','130'],['306','550'],['794','550']].map(([cx, cy]) => (
              <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="5" />
            ))}
          </svg>
          <div className={`${styles.mapNode} ${styles.requestNode}`}><strong>You</strong><span>One request</span></div>
          <div className={`${styles.mapNode} ${styles.answerNode}`}><strong>One answer</strong><span>You verify it</span></div>
          <div className={styles.orchestratorCore}>
            <Image
              src="/brand/beezilla-pointing-cutout-v1.png"
              alt="BeeZilla, the orchestrator"
              width={1204}
              height={1306}
              sizes="260px"
            />
            <span>The orchestrator</span>
          </div>
          {specialists.map((specialist, index) => {
            const Icon = specialist.icon;
            return (
              <div key={specialist.label} className={`${styles.mapNode} ${styles[`specialist${index + 1}`]}`}>
                <span className={styles.trueHex} aria-hidden="true"><Icon /></span>
                <strong>{specialist.label}</strong>
              </div>
            );
          })}
        </figure>
      </div>
    </section>
  );
}

function BoardSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const { progress, reducedMotion } = useScrollProgress(sectionRef, '--board-progress', 1);
  const activeLane = reducedMotion
    ? 5
    : Math.min(boardLanes.length - 1, Math.floor(progress * boardLanes.length));

  return (
    <section ref={sectionRef} id="work-board" className={styles.boardJourney} aria-labelledby="board-title">
      <div className={styles.boardSticky}>
        <div className={styles.boardHeading}>
          <div>
            <p className={styles.eyebrow}>Work you can follow</p>
            <h2 id="board-title">BeeZilla turns each task into cards you can follow.</h2>
          </div>
          <p>Scroll. Watch one task move from To do to Done.</p>
        </div>
        <div className={styles.boardChassis}>
          <aside aria-label="Board status">
            <strong>Board live</strong>
            <span><i /> One orchestrator</span>
            <span>Four specialists</span>
            <span>One task moving</span>
          </aside>
          <div className={styles.boardInterior}>
            <div className={styles.laneGrid}>
              {boardLanes.map((lane, index) => (
                <section
                  key={lane.title}
                  className={index === activeLane ? styles.activeLane : undefined}
                  style={{ '--lane-color': lane.color } as StyleVariables}
                  aria-label={`${lane.title} lane${index === activeLane ? ', active' : ''}`}
                >
                  <header><i /><strong>{lane.title}</strong><span>{index === activeLane ? 2 : 1}</span></header>
                  <article className={styles.laneGhost}>
                    <small>Related task</small>
                    <strong>{lane.example}</strong>
                  </article>
                  <article className={styles.mobileMovingCard}>
                    <small>Current task</small>
                    <strong>Build and verify the client website</strong>
                    <span>{lane.title}</span>
                  </article>
                </section>
              ))}
              <article
                className={styles.movingTask}
                style={{ '--task-x': `${progress * 100}%` } as StyleVariables}
                aria-live="polite"
              >
                <small>Current task</small>
                <strong>Build and verify the client website</strong>
                <span>{boardLanes[activeLane].title}</span>
              </article>
            </div>
          </div>
        </div>
        <div className={styles.boardProgress} aria-hidden="true"><i /></div>
      </div>
    </section>
  );
}

function WorkflowSection() {
  return (
    <section className={styles.workflowSection} aria-labelledby="workflow-title">
      <div className={styles.sectionFrame}>
        <div className={styles.sectionHeading}>
          <p className={styles.eyebrow}>How it works</p>
          <h2 id="workflow-title">This is how BeeZilla works.</h2>
        </div>
        <ol className={styles.workflowPath}>
          {workflow.map((step, index) => (
            <li key={step}>
              <span>{String(index + 1).padStart(2, '0')}</span>
              <p>{step}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function ClosingSection() {
  return (
    <footer className={styles.closingSection}>
      <TechnicalBrush dark />
      <div>
        <span>One conversation.</span>
        <h2>A verified outcome.</h2>
        <a className={styles.chamferButton} href="#iteration-top">Back to the beginning <span aria-hidden="true">↑</span></a>
      </div>
      <Image
        src="/brand/beezilla-pointing-cutout-v1.png"
        alt="BeeZilla points back toward the presentation"
        width={1204}
        height={1306}
        sizes="(max-width: 700px) 65vw, 34vw"
      />
    </footer>
  );
}

function ProductSite({ direction }: { direction: SiteDirection }) {
  return (
    <div className={styles.productSite} data-site-direction={direction}>
      <ProductHero direction={direction} />
      <BenefitSection />
      <ProfessionSection />
      <OrchestratorSection />
      <BoardSection />
      <WorkflowSection />
      <ClosingSection />
    </div>
  );
}

export function RevisionFourExperience({
  journey = 'a',
  siteDirection = 1,
  reviewMode = 'site',
}: {
  journey?: JourneyDirection;
  siteDirection?: SiteDirection;
  reviewMode?: ReviewMode;
}) {
  const namingRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { resolved: nameResolved } = useScrollProgress(namingRef, '--name-progress', 0.91);
  const { resolved: identityResolved } = useScrollProgress(visualRef, '--identity-progress', 0.91);

  return (
    <main id="iteration-top" className={styles.experience} data-journey={journey}>
      <a className={styles.skipLink} href="#names">Skip to the journey</a>
      {reviewMode === 'site' ? <ReviewSwitcher current={siteDirection} /> : null}
      {reviewMode === 'journey' ? <JourneyReviewSwitcher current={{ kind: 'new', id: journey }} /> : null}
      <JourneyPrologue journey={journey} />
      <section ref={namingRef} id="names" className={styles.namingJourney} aria-label="Long-form naming journey">
        <NamingJourney journey={journey} resolved={nameResolved} />
      </section>
      <section ref={visualRef} className={styles.visualJourney} aria-label="Long-form visual identity journey">
        <VisualJourney journey={journey} resolved={identityResolved} />
      </section>
      {identityResolved ? (
        <>
          <ExpressionSystem />
          <ProductSite direction={siteDirection} />
        </>
      ) : null}
    </main>
  );
}
