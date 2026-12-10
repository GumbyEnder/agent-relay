'use client';

import Image from 'next/image';
import type { CSSProperties, RefObject } from 'react';
import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { nameCandidates } from '@/lib/name-candidates';
import { extendedNameCandidates } from '@/lib/extended-name-candidates';
import { HiveContinuation } from '@/components/hive/hive';
import { JourneySound } from '@/components/hive/sound-control';
import { WebsiteJourney } from '@/components/website-journey/website-journey';
import styles from './final-journey.module.css';

type DetailMode = 'source' | 'generated';
type Version = 'v1' | 'v2';
type StyleVariables = CSSProperties & Record<`--${string}`, string | number>;

const screeningStages = [
  'Language pass',
  'Domain research',
  'Mark screening',
  'Memory test',
] as const;

const namingTruths = [
  {
    marker: '01',
    title: 'I wanted something anthropomorphic.',
    body: 'A name that already felt like a character.',
  },
  {
    marker: '02',
    title: 'Everything anthropomorphic was taken.',
    body: 'The obvious names already belonged to someone else.',
  },
  {
    marker: '03',
    title: 'Available domains often cost around $10,000.',
    body: 'A memorable name also had to be practical to own.',
  },
  {
    marker: '04',
    title: 'Other names raised possible trademark conflicts.',
    body: 'Preliminary searches kept narrowing the field.',
  },
  {
    marker: '05',
    title: 'It had to be easy to remember.',
    body: 'Thousands of names. One that stayed with you.',
  },
] as const;

const refinedNamingTruths = namingTruths.map((truth, index) => ({
  ...truth,
  title:
    index === 1
      ? 'But everything anthropomorphic was taken.'
      : truth.title.replace('possible ', ''),
}));

const sourceDetails = [
  { src: '/brand/revision5/source-details/hands.webp', label: 'Hands' },
  { src: '/brand/revision5/source-details/materials.webp', label: 'Materials' },
  {
    src: '/brand/revision5/source-details/core-colours.webp',
    label: 'Core colours',
  },
  { src: '/brand/revision5/source-details/gestures.webp', label: 'Gestures' },
  { src: '/brand/revision5/source-details/antennae.webp', label: 'Antennae' },
  { src: '/brand/revision5/source-details/feet.webp', label: 'Feet' },
  { src: '/brand/revision5/source-details/wings.webp', label: 'Wings' },
  { src: '/brand/revision5/source-details/movement.webp', label: 'Movement' },
  {
    src: '/brand/revision5/source-details/construction.webp',
    label: 'Construction',
  },
  { src: '/brand/revision5/source-details/visor.webp', label: 'Expression' },
] as const;

const generatedDetails = [
  {
    src: '/brand/revision5/core-colours-bars-v3.svg',
    label: 'Core colors',
    alt: 'Four striped bars naming Honey Yellow, Charcoal Black, Porcelain White, and Polished Chrome Silver',
  },
  {
    src: '/brand/revision5/generated-details/materials-spheres.webp',
    label: 'Materials',
    alt: 'Four material spheres: glossy white shell, black composite, brushed silver, and yellow enamel',
  },
  {
    src: '/brand/revision5/generated-details/antennae.webp',
    label: 'Antennae',
  },
  {
    src: '/brand/revision5/generated-details/hands-white-segments-v2.png',
    label: 'Hands',
    alt: 'BeeZilla hand with white finger plates and black articulated joints between each segment',
  },
  {
    src: '/brand/revision5/generated-details/gestures.webp',
    label: 'Gestures',
  },
  { src: '/brand/revision5/generated-details/feet.webp', label: 'Feet' },
  {
    src: '/brand/revision5/generated-details/movement.webp',
    label: 'Movement',
  },
  {
    src: '/brand/revision5/generated-details/expression.webp',
    label: 'Expression',
  },
] as const;

const visualGroups = [
  {
    title: 'I started with colors.',
    details: generatedDetails.slice(0, 1),
    startNumber: 0,
  },
  {
    title: 'I added materials.',
    details: generatedDetails.slice(1, 2),
    startNumber: 1,
  },
  {
    title: 'Then I began anthropomorphizing.',
    details: generatedDetails.slice(2, 4),
    startNumber: 2,
  },
  {
    title: undefined,
    details: generatedDetails.slice(4, 8),
    startNumber: 4,
  },
];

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

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

function sectionProgress(element: HTMLElement | null) {
  if (!element) return 0;
  const bounds = element.getBoundingClientRect();
  return clamp(-bounds.top / Math.max(1, bounds.height - window.innerHeight));
}

function useProgress(ref: RefObject<HTMLElement | null>) {
  const reducedMotion = useReducedMotion();
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let frame = 0;
    let previous = -1;

    const update = () => {
      frame = 0;
      const next = sectionProgress(ref.current);
      if (Math.abs(next - previous) > 0.001) {
        previous = next;
        setProgress(next);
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
  }, [ref, reducedMotion]);

  return { progress, reducedMotion };
}

function TechnicalBrush() {
  return (
    <svg
      className={styles.technicalBrush}
      viewBox="0 0 1200 220"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d="M0 48h142l34 34h172l38 38h210l30-30h146l42 42h386" />
      <path d="M0 152h214l30-30h208l26 26h238l40-40h444" />
      <circle cx="176" cy="82" r="4" />
      <circle cx="478" cy="148" r="4" />
      <circle cx="756" cy="108" r="4" />
    </svg>
  );
}

function DetailBrushes() {
  return (
    <div className={styles.detailBrushes} aria-hidden="true" data-tech-brushes>
      <svg className={styles.traceBrush} viewBox="0 0 640 280" fill="none">
        <g stroke="currentColor" strokeWidth="2">
          <path d="M0 46H304L374 116H640M0 63H294L366 135H640M184 94H278L350 166H640" />
          <path d="M240 21H324L403 100H640M326 25L382 81H640" opacity=".45" />
          <path d="M306 152L368 214H530L552 192H640" strokeWidth="1" />
          <circle cx="184" cy="94" r="4" fill="currentColor" stroke="none" />
          <circle cx="334" cy="180" r="4" fill="white" />
          <circle cx="530" cy="214" r="3" fill="currentColor" />
        </g>
        <g fill="currentColor">
          <path d="M8 14H60L82 36H30ZM68 14H78L100 36H90ZM86 14H94L116 36H108ZM102 14H154L176 36H124Z" />
          <path
            d="M548 236H560V242H548ZM566 236H578V242H566ZM584 236H596V242H584ZM602 236H614V242H602Z"
            opacity=".55"
          />
        </g>
      </svg>
      <svg
        className={styles.registrationBrush}
        viewBox="0 0 480 260"
        fill="none"
      >
        <g stroke="currentColor">
          <path
            d="M0 88H85L129 44H318L352 78H480M0 102H94L138 58H306L338 90H480"
            strokeWidth="1.5"
          />
          <path d="M197 135H302L342 175H480M224 153H294L334 193H480" />
          <path d="M148 118h18m-9-9v18M99 196h18m-9-9v18M390 35h18m-9-9v18" />
          <path d="M263 222h8m7 0h8m7 0h8m7 0h8m7 0h8m7 0h8" strokeWidth="4" />
          <circle cx="197" cy="135" r="3" fill="currentColor" />
          <circle cx="318" cy="44" r="3" fill="white" />
        </g>
        <g fill="currentColor" opacity=".6">
          {Array.from({ length: 18 }, (_, i) => (
            <rect
              key={i}
              x={12 + i * 7}
              y={230 - (i % 3) * 4}
              width="2"
              height={9 + (i % 3) * 4}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}

export function Soundtrack() { return <JourneySound />; }

function OpeningFold() {
  return (
    <section className={styles.opening} aria-labelledby="opening-title">
      <TechnicalBrush />
      <div className={styles.openingHexes} aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className={styles.openingCopy}>
        <p>
          What makes the result meaningful is not what I did, but what I
          didn&apos;t do.
        </p>
        <h1 id="opening-title">The journey started with a name.</h1>
        <a className={styles.creedButton} href="#names">
          Begin the journey
        </a>
      </div>
    </section>
  );
}

const allNameCandidates = [
  ...new Map(
    [...nameCandidates, ...extendedNameCandidates].map((name) => [
      name.toLowerCase(),
      name,
    ]),
  ).values(),
];

const CandidateNames = memo(function CandidateNames() {
  return allNameCandidates.map((name, index) => (
    <span key={name} data-candidate-name={name}>
      <i>{String(index + 1).padStart(4, '0')}</i>
      {name}
    </span>
  ));
});

function CandidateField({
  progress,
  current,
}: {
  progress: number;
  current: Version;
}) {
  if (current === 'v2')
    return (
      <div
        className={`${styles.candidateField} ${styles.candidateViewport}`}
        style={
          { '--name-progress': Math.min(1, progress / 0.93) } as StyleVariables
        }
        data-name-stream
        aria-hidden="true"
      >
        <div className={styles.candidateTrack} data-name-track>
          <CandidateNames />
        </div>
      </div>
    );
  return (
    <div
      className={styles.candidateField}
      style={{ '--name-progress': progress } as StyleVariables}
      aria-hidden="true"
    >
      {nameCandidates.map((name, index) => (
        <span
          key={`${name}-${index}`}
          style={{ '--candidate': index } as StyleVariables}
        >
          <i>{String(index + 1).padStart(3, '0')}</i>
          {name}
        </span>
      ))}
    </div>
  );
}

function NamingFold({ current }: { current: Version }) {
  const ref = useRef<HTMLElement>(null);
  const { progress, reducedMotion } = useProgress(ref);
  const truths = current === 'v2' ? refinedNamingTruths : namingTruths;
  const activeTruth = Math.min(
    truths.length - 1,
    Math.floor(progress / (0.9 / truths.length)),
  );
  const resolved = progress >= 0.93;

  return (
    <section
      id="names"
      ref={ref}
      className={styles.namingJourney}
      data-reduced={reducedMotion || undefined}
      aria-label="The naming journey"
    >
      <div
        className={styles.namingSticky}
        data-resolved={resolved || undefined}
        style={
          {
            '--noise-opacity': reducedMotion
              ? 1
              : 1 - clamp((progress - 0.83) / 0.075),
          } as StyleVariables
        }
      >
        <CandidateField progress={progress} current={current} />

        <ol className={styles.screeningRail} aria-label="Four screening passes">
          {screeningStages.map((stage, index) => (
            <li
              key={stage}
              data-passed={progress >= (index + 1) * 0.18 || undefined}
            >
              <i>{String(index + 1).padStart(2, '0')}</i>
              <span>{stage}</span>
            </li>
          ))}
        </ol>

        <div className={styles.namingTruths} aria-live="polite">
          {truths.map((truth, index) => (
            <article
              key={truth.marker}
              data-active={index === activeTruth || undefined}
            >
              <i>{truth.marker}</i>
              <h2>{truth.title}</h2>
              <p>{truth.body}</p>
            </article>
          ))}
        </div>

        {resolved ? (
          <div className={styles.nameResolution} aria-live="polite">
            <p>The noise clears.</p>
            <h2>BeeZilla.net</h2>
            <strong>Highly memorable.</strong>
          </div>
        ) : null}

        <div className={styles.nameProgress} aria-hidden="true">
          <i style={{ transform: `scaleX(${progress})` }} />
        </div>
      </div>
    </section>
  );
}

function VisualThreshold({ current }: { current: Version }) {
  return (
    <section className={styles.visualThreshold} aria-labelledby="visual-title">
      <TechnicalBrush />
      <div>
        <p>The name was only the beginning.</p>
        <h2 id="visual-title">
          {current === 'v2'
            ? 'I started with colors.'
            : 'A name still needs a face.'}
        </h2>
      </div>
    </section>
  );
}

function DetailFold({
  details,
  index,
  title,
  refined = false,
  startNumber = index * 2,
}: {
  details: ReadonlyArray<{ src: string; label: string; alt?: string }>;
  index: number;
  title?: string;
  refined?: boolean;
  startNumber?: number;
}) {
  const ref = useRef<HTMLElement>(null);
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (reducedMotion || refined) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setVisible(true);
      },
      { threshold: 0.3 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [reducedMotion, refined]);

  return (
    <section
      ref={ref}
      className={styles.detailFold}
      data-visible={visible || reducedMotion || undefined}
      data-single={details.length === 1 || undefined}
      data-titled={Boolean(title) || undefined}
      data-refined={refined || undefined}
      aria-label={`Character detail reveal ${index + 1}`}
      aria-labelledby={
        title
          ? index === 0
            ? 'visual-title'
            : `visual-group-${index}`
          : undefined
      }
    >
      {refined ? <DetailBrushes /> : null}
      {title ? (
        <h2
          className={styles.detailTitle}
          id={index === 0 ? 'visual-title' : `visual-group-${index}`}
        >
          {title}
        </h2>
      ) : null}
      <div className={styles.detailGrid}>
        {details.map((detail, detailIndex) => (
          <figure key={detail.label}>
            {refined ? (
              <CenteredDetail detail={detail} />
            ) : (
              <div className={styles.detailFrame}>
                <Image
                  src={detail.src}
                  alt={
                    detail.alt ??
                    `Close study of the character's ${detail.label.toLowerCase()}`
                  }
                  width={1000}
                  height={1000}
                  sizes="(max-width: 720px) 78vw, 38vw"
                />
              </div>
            )}
            <figcaption>
              <i>{String(startNumber + detailIndex + 1).padStart(2, '0')}</i>
              {detail.label}
            </figcaption>
          </figure>
        ))}
      </div>
      {!refined ? (
        <>
          <div className={styles.shutterTop} aria-hidden="true" />
          <div className={styles.shutterBottom} aria-hidden="true" />
        </>
      ) : null}
    </section>
  );
}

function CenteredDetail({
  detail,
}: {
  detail: { src: string; label: string; alt?: string };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open || reducedMotion) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const bounds = ref.current?.getBoundingClientRect();
      if (
        bounds &&
        bounds.top + bounds.height / 2 <= window.innerHeight * 0.56
      ) {
        setOpen(true);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [open, reducedMotion]);

  return (
    <div
      ref={ref}
      className={styles.detailFrame}
      data-centered-detail={detail.label}
      data-open={open || reducedMotion || undefined}
    >
      <Image
        src={detail.src}
        alt={
          detail.alt ??
          `Close study of the character's ${detail.label.toLowerCase()}`
        }
        width={1000}
        height={1000}
        sizes="(max-width: 720px) 78vw, 38vw"
      />
      <div className={styles.shutterTop} aria-hidden="true" />
      <div className={styles.shutterBottom} aria-hidden="true" />
    </div>
  );
}

function IdentityReveal({ current }: { current: Version }) {
  if (current === 'v2') return <CinematicIdentity />;

  return (
    <section className={styles.identityReveal} aria-labelledby="identity-title">
      <Image
        src="/brand/chosen-4k-plain-v1.png"
        alt="The final BeeZilla character: a friendly white, black, silver, and yellow robot"
        width={1678}
        height={937}
        sizes="100vw"
      />
      <div className={styles.identityCaption}>
        <p>Memorable. Recognizable. Anthropomorphic.</p>
        <h2 id="identity-title">BeeZilla</h2>
      </div>
    </section>
  );
}

function CinematicIdentity() {
  const ref = useRef<HTMLElement>(null);
  const { progress, reducedMotion } = useProgress(ref);
  // Preserve the reveal timing and hold for two viewport steps, including the next fold's 50svh overlap.
  const revealProgress = Math.min(1, progress * 2.84);
  const revealed = revealProgress >= 0.34 || reducedMotion;
  return (
    <section
      ref={ref}
      className={styles.identityJourney}
      data-identity-journey
      data-reduced={reducedMotion || undefined}
    >
      <div className={styles.identityStage}>
        <div
          className={styles.identityIntro}
          data-identity-intro
          data-cleared={revealProgress >= 0.22 || undefined}
          aria-hidden={(!reducedMotion && revealed) || undefined}
        >
          <h2>Finally, I brought it to life.</h2>
        </div>
        <div
          className={styles.sheetReveal}
          data-identity-sheet
          data-revealed={revealed || undefined}
          aria-hidden={!revealed || undefined}
          aria-label="BeeZilla character sheet"
        >
          <Image
            src="/brand/hive-revision-2/character-sheet-final.png"
            alt="BeeZilla character sheet with corrected white hands and fingertips, name and turnaround views"
            width={1672}
            height={941}
            sizes="100vw"
          />
          <p className={styles.sheetLowerThird}>
            Relatable, without the uncanny valley.
          </p>
        </div>
      </div>
    </section>
  );
}

function CharacterSheet({ current }: { current: Version }) {
  return (
    <section
      className={styles.characterSheet}
      aria-label="BeeZilla character sheet"
    >
      <Image
        src={
          current === 'v2'
            ? '/brand/hive-revision-2/character-sheet-final.png'
            : '/brand/chosen-character-sheet-plain-v1.png'
        }
        alt="The approved BeeZilla character sheet with the final character and turnaround views"
        width={1672}
        height={941}
        sizes="100vw"
      />
    </section>
  );
}

function ExpressionFold() {
  return (
    <section
      className={styles.expressionFold}
      aria-labelledby="expression-title"
    >
      <h2 id="expression-title">A language of expression.</h2>
      <div>
        <Image
          src="/brand/beezilla-faces.png"
          alt="The complete BeeZilla expression sheet"
          width={1672}
          height={941}
          sizes="100vw"
        />
      </div>
    </section>
  );
}

const expressionRows = [
  {
    top: 50,
    description:
      'Love, joy, crossed-out eyes, surprise, tears, playfulness, and fiery eyes',
  },
  {
    top: 346,
    description:
      'Thinking, affection, nervousness, loading, contentment, an idea, and astonishment',
  },
  {
    top: 646,
    description:
      'Neutral, smiling, attentive, unimpressed, angry, skeptical, and dizzy',
  },
];

const expressionLabels = [
  'love',
  'joy',
  'crossed-eyes',
  'surprised',
  'tears',
  'playful',
  'fiery',
  'thinking',
  'affection',
  'nervous',
  'loading',
  'content',
  'idea',
  'astonished',
  'neutral',
  'smiling',
  'attentive',
  'unimpressed',
  'angry',
  'skeptical',
  'dizzy',
];

function ExpressionImage({ index }: { index: number }) {
  const label = expressionLabels[index];
  return (
    <Image
      src={`/brand/revision6/expressions/${String(index + 1).padStart(2, '0')}-${label}.png`}
      alt={`BeeZilla: ${label.replaceAll('-', ' ')}`}
      width={229}
      height={225}
      sizes="240px"
      data-expression-image={index + 1}
    />
  );
}

function StaticExpressions() {
  return (
    <section
      className={styles.staticExpressions}
      aria-labelledby="expression-title"
    >
      <h2 id="expression-title">A language of expression.</h2>
      <div>
        {expressionLabels.map((label, index) => (
          <ExpressionImage key={label} index={index} />
        ))}
      </div>
    </section>
  );
}

function ScrollingExpressions() {
  const ref = useRef<HTMLElement>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    const section = ref.current;
    if (!section || reducedMotion) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const bounds = section.getBoundingClientRect();
      const sticky = section.firstElementChild!.getBoundingClientRect();
      const elapsed = window.innerHeight - bounds.top;
      section
        .querySelectorAll<HTMLElement>('[data-expression-row]')
        .forEach((row, index) => {
          // Each row starts as it enters, before the entire fold reaches the middle.
          // Its own offset preserves the first expressions in the lower rows.
          const offset = row.getBoundingClientRect().top - sticky.top;
          // Let the first complete cutout clear the bottom edge before moving.
          // This still starts during entry, before the section reaches its pin.
          const start =
            offset +
            row.getBoundingClientRect().height +
            Math.max(120, window.innerHeight * 0.15);
          const progress = clamp(
            (elapsed - start) / Math.max(1, bounds.height - start),
          );
          const strip = row.firstElementChild as HTMLElement;
          strip.style.setProperty(
            '--row-progress',
            String(index === 1 ? 1 - progress : progress),
          );
        });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [reducedMotion]);

  if (reducedMotion) return <StaticExpressions />;

  return (
    <section
      ref={ref}
      className={styles.expressionJourney}
      aria-labelledby="expression-title"
    >
      <div className={styles.expressionSticky}>
        <h2 id="expression-title">A language of expression.</h2>
        <div className={styles.expressionRows}>
          {expressionRows.map((row, index) => (
            <div
              className={styles.expressionWindow}
              key={row.top}
              data-expression-row={index + 1}
            >
              <div
                className={styles.expressionStrip}
                style={
                  {
                    '--row-progress': index === 1 ? 1 : 0,
                    '--crop-top': row.top,
                  } as StyleVariables
                }
              >
                {Array.from({ length: 7 }, (_, column) => (
                  <ExpressionImage key={column} index={index * 7 + column} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function FinalJourney({
  detailMode,
  current,
}: {
  detailMode: DetailMode;
  current: Version;
}) {
  const details = detailMode === 'generated' ? generatedDetails : sourceDetails;
  const pairs = Array.from(
    { length: Math.ceil(details.length / 2) },
    (_, index) => details.slice(index * 2, index * 2 + 2),
  );

  return (
    <main
      className={`${styles.experience} ${current === 'v2' ? styles.continuous : ''}`}
      data-version={current}
    >
      <a className={styles.skipLink} href="#names">
        Skip to the naming journey
      </a>
      <Soundtrack />
      <OpeningFold />
      <NamingFold current={current} />
      {current === 'v1' ? <VisualThreshold current={current} /> : null}
      <div className={styles.detailSequence}>
        {current === 'v2'
          ? visualGroups.map((group, index) => (
              <DetailFold key={index} {...group} index={index} refined />
            ))
          : pairs.map((pair, index) => (
              <DetailFold key={index} details={pair} index={index} />
            ))}
      </div>
      {current === 'v2' ? (
        <div className={styles.finale}>
          <IdentityReveal current={current} />
          <ScrollingExpressions />
          <WebsiteJourney />
          <HiveContinuation />
        </div>
      ) : (
        <>
          <IdentityReveal current={current} />
          <CharacterSheet current={current} />
          <ExpressionFold />
        </>
      )}
    </main>
  );
}
