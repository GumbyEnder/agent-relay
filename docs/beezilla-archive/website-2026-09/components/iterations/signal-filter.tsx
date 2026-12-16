'use client';

import Image from 'next/image';
import type { CSSProperties, RefObject } from 'react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { nameCandidates } from '@/lib/name-candidates';
import {
  rejectionNotes,
  screeningStages,
  visualStudies,
} from '@/lib/iteration-data';
import { ReviewSwitcher } from './review-switcher';
import { SharedProduct } from './shared-product';
import styles from './iteration.module.css';

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

function sectionProgress(element: HTMLElement | null) {
  if (!element) return 0;
  const rect = element.getBoundingClientRect();
  const distance = Math.max(1, rect.height - window.innerHeight);
  return clamp(-rect.top / distance);
}

function subscribeToReducedMotion(callback: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function getReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function useJourneyProgress(
  nameRef: RefObject<HTMLElement | null>,
  visualRef: RefObject<HTMLElement | null>,
) {
  const reducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotion,
    () => false,
  );
  const [nameResolved, setNameResolved] = useState(false);
  const [identityResolved, setIdentityResolved] = useState(false);

  useEffect(() => {
    let frame = 0;
    let lastName = false;
    let lastIdentity = false;

    const update = () => {
      frame = 0;
      const nameProgress = sectionProgress(nameRef.current);
      const visualProgress = sectionProgress(visualRef.current);
      nameRef.current?.style.setProperty(
        '--journey-progress',
        String(nameProgress),
      );
      visualRef.current?.style.setProperty(
        '--visual-progress',
        String(visualProgress),
      );

      const showName = nameProgress >= 0.91;
      const showIdentity = visualProgress >= 0.92;
      if (showName !== lastName) {
        lastName = showName;
        setNameResolved(showName);
      }
      if (showIdentity !== lastIdentity) {
        lastIdentity = showIdentity;
        setIdentityResolved(showIdentity);
      }
    };

    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    frame = window.requestAnimationFrame(update);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [nameRef, reducedMotion, visualRef]);

  return { nameResolved, identityResolved };
}

function seeded(index: number, salt: number) {
  const value = Math.sin((index + 1) * (12.9898 + salt * 9.713)) * 43758.5453;
  return value - Math.floor(value);
}

function CandidateCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const draw = (width: number, height: number) => {
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.font = `${Math.max(8, Math.min(12, width / 115))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      context.textBaseline = 'middle';

      nameCandidates.forEach((name, index) => {
        const x = seeded(index, 1) * width;
        const y = seeded(index, 2) * height;
        const alpha = 0.12 + seeded(index, 3) * 0.44;
        context.fillStyle = `rgba(255,255,255,${alpha})`;
        context.fillText(name.toUpperCase(), x, y);
      });
    };

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      draw(
        Math.max(1, entry.contentRect.width),
        Math.max(1, entry.contentRect.height),
      );
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  return (
    <canvas ref={canvasRef} className={styles.nameCanvas} aria-hidden="true" />
  );
}

function NameColumns() {
  const visibleNames = nameCandidates.slice(0, 280);
  const columns = Array.from({ length: 8 }, (_, column) =>
    visibleNames.filter((_, index) => index % 8 === column),
  );

  return (
    <div className={styles.nameColumns} aria-hidden="true">
      {columns.map((names, column) => (
        <div key={column} style={{ '--column': column } as CSSProperties}>
          {names.map((name, index) => (
            <span
              key={`${name}-${index}`}
              className={
                (index + column) % 5 === 0 ? styles.struckName : undefined
              }
            >
              {name}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function SignalFilterNameJourney({ resolved }: { resolved: boolean }) {
  return (
    <div className={styles.nameSticky}>
      <CandidateCanvas />
      <NameColumns />
      <div className={styles.filterAperture} aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <header className={styles.journeyHeader}>
        <span>01 / The naming search</span>
        <p>Hundreds of candidates. Thousands of naming passes.</p>
      </header>
      <div className={styles.stageLabels} aria-hidden="true">
        {screeningStages.map((stage, index) => (
          <div key={stage.label} style={{ '--stage': index } as CSSProperties}>
            <span>{String(index + 1).padStart(2, '0')}</span>
            <strong>{stage.label}</strong>
            <small>{stage.detail}</small>
          </div>
        ))}
      </div>
      <div className={styles.rejectionTicker} aria-hidden="true">
        {[...rejectionNotes, ...rejectionNotes].map((note, index) => (
          <span key={`${note}-${index}`}>{note}</span>
        ))}
      </div>
      <div className={styles.nameNarrative}>
        <p>The obvious names disappeared first.</p>
        <p>
          The memorable ones still had to survive spelling, sound, domain
          research, and preliminary mark screening.
        </p>
        <p>Every pass removed more noise.</p>
      </div>
      {resolved ? (
        <div className={styles.nameResolution} aria-live="polite">
          <span>The signal</span>
          <h2>BeeZilla.net</h2>
          <p>Clear enough to say once. Distinct enough to remember.</p>
          <small>
            Exploratory screening informed the selection; it is not legal
            clearance.
          </small>
        </div>
      ) : null}
      <div className={styles.progressRail} aria-hidden="true">
        <i />
      </div>
    </div>
  );
}

function SignalFilterVisualJourney({ resolved }: { resolved: boolean }) {
  return (
    <div className={styles.visualSticky}>
      <header className={styles.journeyHeader}>
        <span>02 / The visual search</span>
        <p>A name still needed a face.</p>
      </header>
      <div
        className={styles.visualStudies}
        aria-label="Discarded visual directions explored before the final identity"
      >
        {visualStudies.map((study, index) => (
          <figure key={study.src} style={{ '--study': index } as CSSProperties}>
            <Image
              src={study.src}
              alt={`${study.label}, an earlier direction not selected as the final character`}
              width={1920}
              height={1080}
            />
            <figcaption>
              <span>{String(index + 1).padStart(2, '0')}</span>
              {study.label}
              <i>Not selected</i>
            </figcaption>
          </figure>
        ))}
      </div>
      <div className={styles.visualMethod} aria-hidden="true">
        <span>Silhouette</span>
        <span>Proportion</span>
        <span>Visor</span>
        <span>Antennae</span>
        <span>Expression</span>
        <span>Material</span>
      </div>
      {resolved ? (
        <div className={styles.identityResolution} aria-live="polite">
          <div className={styles.finalCharacterCrop}>
            <Image
              src="/brand/beezilla-pointing-white-v1.png"
              alt="The selected BeeZilla character looks and points toward the final direction statement"
              width={1204}
              height={1306}
            />
          </div>
          <div>
            <span>Final direction</span>
            <h2>Refined through iteration.</h2>
            <p>Recognized in an instant.</p>
          </div>
        </div>
      ) : null}
      <div className={styles.progressRail} aria-hidden="true">
        <i />
      </div>
    </div>
  );
}

export function SignalFilter() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useJourneyProgress(
    nameRef,
    visualRef,
  );

  return (
    <main
      id="iteration-top"
      className={`${styles.iteration} ${styles.signalFilter}`}
    >
      <a className={styles.skipLink} href="#journey-start">
        Skip to the journey
      </a>
      <ReviewSwitcher current={1} />

      <section className={styles.prologue} aria-labelledby="prologue-title">
        <div className={styles.techLines} aria-hidden="true" />
        <div className={styles.prologueIndex}>CONCEPT 01 / SIGNAL FILTER</div>
        <div className={styles.prologueCopy}>
          <span>A name is easy.</span>
          <h1 id="prologue-title">The right name has to survive the search.</h1>
          <p>
            This is the work before the answer: every direction tested, every
            weak route removed, every signal made clearer.
          </p>
          <a href="#journey-start">
            Enter the search <b aria-hidden="true">↓</b>
          </a>
        </div>
        <div className={styles.prologueMetric}>
          <span>Names</span>
          <strong>Hundreds</strong>
          <i />
          <span>Iterations</span>
          <strong>Thousands</strong>
        </div>
      </section>

      <section
        id="journey-start"
        ref={nameRef}
        className={styles.nameJourney}
        aria-label="Long-form naming journey"
      >
        <SignalFilterNameJourney resolved={nameResolved} />
      </section>

      <section
        ref={visualRef}
        className={styles.visualJourney}
        aria-label="Long-form visual identity journey"
      >
        <SignalFilterVisualJourney resolved={identityResolved} />
      </section>

      {identityResolved ? <SharedProduct concept={1} /> : null}
    </main>
  );
}
