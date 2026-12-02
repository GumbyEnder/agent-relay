'use client';

import Image from 'next/image';
import { Pause, Play, ShieldCheck } from 'lucide-react';
import type { CSSProperties } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  benefits,
  boardCards,
  expressions,
  lanes,
  professions,
  specialists,
  workflow,
  type IterationNumber,
} from '@/lib/iteration-data';
import styles from './iteration.module.css';

function subscribeToReducedMotion(callback: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function getReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function ExpressionStrip() {
  const stripRef = useRef<HTMLDivElement>(null);

  const move = (direction: -1 | 1) => {
    stripRef.current?.scrollBy({
      left: direction * Math.min(stripRef.current.clientWidth * 0.74, 680),
      behavior: 'smooth',
    });
  };

  return (
    <section className={styles.expressions} aria-labelledby="expressions-title">
      <div className={styles.sectionWidth}>
        <div className={styles.sectionLabel}>
          The identity / Expression system
        </div>
        <div className={styles.expressionHeading}>
          <div>
            <h2 id="expressions-title">Memorable, expressive!</h2>
            <p>
              A face that can signal focus, care, doubt, momentum, and delight
              before a word is spoken.
            </p>
          </div>
          <div className={styles.expressionControls}>
            <button
              type="button"
              onClick={() => move(-1)}
              aria-label="Previous expressions"
            >
              ←
            </button>
            <button
              type="button"
              onClick={() => move(1)}
              aria-label="Next expressions"
            >
              →
            </button>
          </div>
        </div>
        <div ref={stripRef} className={styles.expressionStrip}>
          {expressions.map((expression, index) => (
            <figure key={expression.label}>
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
      </div>
    </section>
  );
}

function ProductOpening() {
  return (
    <>
      <section
        className={styles.productThreshold}
        aria-label="The journey becomes the product"
      >
        <span>Journey complete</span>
        <strong>The first product direction begins here.</strong>
        <i aria-hidden="true" />
      </section>

      <section
        className={styles.productOpening}
        aria-labelledby="product-title"
      >
        <div className={styles.oldWay}>
          <div className={styles.openingTag}>The old way / Confusion</div>
          <h2>More time fixing than building.</h2>
          <ul>
            <li>Technically complex setup</li>
            <li>Nothing moves until you teach it how</li>
            <li>Little clarity behind the scenes</li>
          </ul>
          <div className={styles.confusionField} aria-hidden="true">
            <span>WHICH MODEL?</span>
            <span>WHERE DID IT GO?</span>
            <span>DID IT FINISH?</span>
            <span>WHO CHECKS THIS?</span>
            <span>WHAT HAPPENS NEXT?</span>
          </div>
        </div>
        <div className={styles.newWay}>
          <div className={styles.openingTag}>The new way / Clarity</div>
          <div className={styles.newWayCopy}>
            <h1 id="product-title">
              One voice.
              <span>The whole hive.</span>
            </h1>
            <p>
              Say what you need. One orchestrator turns it into visible work,
              coordinates the right team, and brings back a result you can
              verify.
            </p>
            <a href="#product-board" className={styles.heroTarget}>
              Watch the work <span aria-hidden="true">↙</span>
            </a>
          </div>
          <div
            className={styles.productCharacterCrop}
            aria-label="BeeZilla looking toward the old way"
          >
            <Image
              src="/brand/beezilla-pointing-white-v1.png"
              alt="BeeZilla looks and points down-left toward the Watch the work control"
              width={1204}
              height={1306}
              priority={false}
            />
          </div>
          <svg
            className={styles.signalTrace}
            viewBox="0 0 620 280"
            aria-hidden="true"
          >
            <path d="M0 220H148l42-42h104l52-52h220l54-54" />
            <circle cx="190" cy="178" r="5" />
            <circle cx="346" cy="126" r="5" />
            <circle cx="566" cy="126" r="5" />
          </svg>
        </div>
      </section>
    </>
  );
}

function Benefits() {
  return (
    <section
      id="product-system"
      className={styles.benefitSection}
      aria-labelledby="benefit-title"
    >
      <div className={styles.sectionWidth}>
        <div className={styles.sectionLabel}>
          A clear path through complex work
        </div>
        <div className={styles.benefitIntro}>
          <h2 id="benefit-title">
            You bring the judgment. The system handles the machinery.
          </h2>
          <p>Natural conversation in. Visible, verifiable work out.</p>
        </div>
        <div className={styles.benefitRail}>
          {benefits.map((benefit, index) => {
            const Icon = benefit.icon;
            return (
              <article key={benefit.title}>
                <span className={styles.hexIcon} aria-hidden="true">
                  <Icon />
                </span>
                <div>
                  <i>
                    {String(index + 1).padStart(2, '0')} / {benefit.short}
                  </i>
                  <h3>{benefit.title}</h3>
                  <p>{benefit.copy}</p>
                </div>
              </article>
            );
          })}
        </div>
        <p className={styles.subscriptionProof}>
          Works with your existing Codex and Claude Code subscriptions.
        </p>
      </div>
    </section>
  );
}

function OrchestratorDiagram() {
  return (
    <section
      className={styles.orchestratorSection}
      aria-labelledby="orchestrator-title"
    >
      <div className={styles.sectionWidth}>
        <div className={styles.orchestratorIntro}>
          <div>
            <div className={styles.sectionLabel}>One point of coordination</div>
            <h2 id="orchestrator-title">
              You speak to the orchestrator. He coordinates with the rest.
            </h2>
          </div>
          <p>
            Like a great executive assistant, BeeZilla keeps the overview,
            decides when a specialist should answer, and returns one coherent
            result.
          </p>
        </div>
        <figure className={styles.routeDiagram}>
          <figcaption className={styles.visuallyHidden}>
            Your request enters one BeeZilla orchestrator, routes to six
            specialist capabilities, and returns as a verified outcome.
          </figcaption>
          <svg viewBox="0 0 1100 620" aria-hidden="true">
            <g className={styles.routeLines}>
              <path d="M188 206H350" />
              <path d="M750 206H912" />
              <path d="M550 302V366" />
              <path d="M130 366H970" />
              {[130, 298, 466, 634, 802, 970].map((x) => (
                <path key={x} d={`M${x} 366V424`} />
              ))}
            </g>
            <g className={styles.routeTerminals}>
              <circle cx="188" cy="206" r="6" />
              <circle cx="350" cy="206" r="6" />
              <circle cx="750" cy="206" r="6" />
              <circle cx="912" cy="206" r="6" />
              {[130, 298, 466, 634, 802, 970].map((x) => (
                <circle key={x} cx={x} cy="366" r="5" />
              ))}
            </g>
            <g className={styles.routeNode}>
              <polygon points="28,206 58,156 160,156 190,206 160,256 58,256" />
              <text x="109" y="198">
                YOU ASK
              </text>
              <text className={styles.routeSub} x="109" y="222">
                ONE REQUEST
              </text>
            </g>
            <g className={`${styles.routeNode} ${styles.routeCore}`}>
              <polygon points="350,206 405,110 695,110 750,206 695,302 405,302" />
              <text x="550" y="190">
                BEEZILLA
              </text>
              <text className={styles.routeSub} x="550" y="222">
                THE ORCHESTRATOR
              </text>
            </g>
            <g className={styles.routeNode}>
              <polygon points="910,206 940,156 1042,156 1072,206 1042,256 940,256" />
              <text x="991" y="198">
                YOU VERIFY
              </text>
              <text className={styles.routeSub} x="991" y="222">
                ONE OUTCOME
              </text>
            </g>
            {specialists.map((specialist, index) => {
              const x = 130 + index * 168;
              return (
                <g className={styles.specialistNode} key={specialist.label}>
                  <polygon
                    points={`${x - 57},474 ${x - 29},424 ${x + 29},424 ${x + 57},474 ${x + 29},524 ${x - 29},524`}
                  />
                  <text x={x} y="552">
                    {specialist.label.toUpperCase()}
                  </text>
                </g>
              );
            })}
          </svg>
        </figure>
        <div className={styles.mobileRoute} aria-label="Orchestration sequence">
          <strong>You ask</strong>
          <span>↓</span>
          <strong>One orchestrator</strong>
          <span>↓</span>
          <ul>
            {specialists.map((specialist) => (
              <li key={specialist.label}>{specialist.label}</li>
            ))}
          </ul>
          <span>↓</span>
          <strong>You verify one outcome</strong>
        </div>
      </div>
    </section>
  );
}

function ProfessionStatement() {
  const reducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotion,
    () => false,
  );
  const [profession, setProfession] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (!playing || reducedMotion) return;
    const timer = window.setInterval(
      () => setProfession((current) => (current + 1) % professions.length),
      1700,
    );
    return () => window.clearInterval(timer);
  }, [playing, reducedMotion]);

  return (
    <section
      className={styles.professionSection}
      aria-labelledby="profession-title"
    >
      <div className={styles.sectionWidth}>
        <h2 id="profession-title">
          You are already a{' '}
          <span aria-live="polite">{professions[profession]}</span>. Let
          BeeZilla do the technical work.
        </h2>
        <button
          type="button"
          onClick={() => {
            if (reducedMotion) {
              setProfession((current) => (current + 1) % professions.length);
            } else {
              setPlaying((value) => !value);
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
          {playing && !reducedMotion ? (
            <Pause aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" />
          )}
        </button>
      </div>
    </section>
  );
}

function ProductBoard() {
  const boardRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotion,
    () => false,
  );
  const [activeLane, setActiveLane] = useState(0);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(Boolean(entry?.isIntersecting)),
      { threshold: 0.25 },
    );
    observer.observe(board);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || reducedMotion) return;
    const timer = window.setInterval(
      () => setActiveLane((lane) => (lane + 1) % lanes.length),
      1450,
    );
    return () => window.clearInterval(timer);
  }, [inView, reducedMotion]);

  return (
    <section
      ref={boardRef}
      id="product-board"
      className={styles.boardSection}
      aria-labelledby="board-title"
    >
      <div className={styles.sectionWidth}>
        <div className={styles.boardIntro}>
          <div>
            <div className={styles.sectionLabel}>
              Work you can actually follow
            </div>
            <h2 id="board-title">Watch the work move.</h2>
          </div>
          <p>
            The board stays true to the product: every task has a visible state,
            every exception can ask for you, and every handoff can be checked.
          </p>
        </div>
        <div className={styles.boardControls}>
          <button
            type="button"
            onClick={() =>
              viewportRef.current?.scrollBy({ left: -360, behavior: 'smooth' })
            }
            aria-label="Scroll board left"
          >
            ←
          </button>
          <button
            type="button"
            onClick={() =>
              viewportRef.current?.scrollBy({ left: 360, behavior: 'smooth' })
            }
            aria-label="Scroll board right"
          >
            →
          </button>
        </div>
        <div
          ref={viewportRef}
          className={styles.boardViewport}
          aria-label="Six-column product board; use the adjacent controls or scroll horizontally on small screens"
        >
          <div className={styles.boardGrid}>
            <svg
              className={styles.boardRoute}
              viewBox="0 0 1200 540"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path d="M100 231V262H1100V231" />
              {[300, 500, 700, 900].map((x) => (
                <path key={x} d={`M${x} 231V262`} />
              ))}
              {[100, 300, 500, 700, 900, 1100].map((x) => (
                <circle key={x} cx={x} cy="231" r="4" />
              ))}
            </svg>
            {lanes.map((lane, index) => (
              <section
                key={lane.name}
                className={activeLane === index ? styles.activeLane : undefined}
                style={{ '--lane': lane.color } as CSSProperties}
                aria-label={`${lane.name} lane`}
              >
                <header>
                  <i />
                  <strong>{lane.name}</strong>
                  <span>{index + 1}</span>
                </header>
                <article>
                  <small>{boardCards[index].meta}</small>
                  <h3>{boardCards[index].title}</h3>
                  <footer>
                    <span /> <span /> <span />
                  </footer>
                </article>
                {index === 3 ? (
                  <div className={styles.blockedFlag}>
                    Blocked · needs your answer
                  </div>
                ) : null}
              </section>
            ))}
          </div>
        </div>
        <div
          className={styles.boardLegend}
          aria-label="Board status color legend"
        >
          {lanes.map((lane) => (
            <span key={lane.name}>
              <i style={{ background: lane.color }} />
              {lane.name}
            </span>
          ))}
          <span>
            <i style={{ background: '#e05d5d' }} />
            Blocked
          </span>
        </div>
      </div>
    </section>
  );
}

function Workflow() {
  return (
    <section
      className={styles.workflowSection}
      aria-labelledby="workflow-title"
    >
      <div className={styles.sectionWidth}>
        <div className={styles.sectionLabel}>How it works</div>
        <div className={styles.workflowIntro}>
          <h2 id="workflow-title">
            From one conversation to a verified outcome.
          </h2>
          <p>
            Eight clear moves. You stay at the level of intention and judgment.
          </p>
        </div>
        <ol className={styles.workflowRail}>
          {workflow.map((step, index) => {
            const Icon = step.icon;
            return (
              <li key={step.title}>
                <span className={styles.hexIcon} aria-hidden="true">
                  <Icon />
                </span>
                <div>
                  <i>{String(index + 1).padStart(2, '0')}</i>
                  <h3>{step.title}</h3>
                  <p>{step.copy}</p>
                </div>
              </li>
            );
          })}
        </ol>
        <div className={styles.privacyStatement}>
          <span className={styles.hexIcon} aria-hidden="true">
            <ShieldCheck />
          </span>
          <p>
            <strong>Your project stays yours.</strong> A verified workflow can
            strengthen the Hive without exposing anything about the project that
            proved it.
          </p>
        </div>
      </div>
    </section>
  );
}

export function SharedProduct({ concept }: { concept: IterationNumber }) {
  return (
    <div className={styles.product} data-concept={concept}>
      <ProductOpening />
      <ExpressionStrip />
      <Benefits />
      <OrchestratorDiagram />
      <ProfessionStatement />
      <ProductBoard />
      <Workflow />
      <footer className={styles.productFooter}>
        <span>One voice. The whole hive.</span>
        <a href="#iteration-top">Return to the beginning ↑</a>
      </footer>
    </div>
  );
}
