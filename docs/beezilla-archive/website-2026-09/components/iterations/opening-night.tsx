'use client';

import Image from 'next/image';
import type { CSSProperties } from 'react';
import { useRef } from 'react';
import { nameCandidates } from '@/lib/name-candidates';
import {
  rejectionNotes,
  screeningStages,
  visualStudies,
} from '@/lib/iteration-data';
import { useDualJourneyProgress } from './journey-runtime';
import { ReviewSwitcher } from './review-switcher';
import { SharedProduct } from './shared-product';
import shared from './iteration.module.css';
import styles from './journey-concepts.module.css';

export function OpeningNight() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useDualJourneyProgress(
    nameRef,
    visualRef,
    0.92,
    0.92,
  );

  return (
    <main
      id="iteration-top"
      className={`${shared.iteration} ${styles.concept} ${styles.stage}`}
    >
      <a className={shared.skipLink} href="#name-callboard">
        Skip to the journey
      </a>
      <ReviewSwitcher current={7} />

      <section className={styles.stagePrologue}>
        <p className={styles.kicker}>Concept 07 / Opening night</p>
        <div className={styles.stageLights} aria-hidden="true" />
        <div>
          <span>Before the house opened, everything auditioned.</span>
          <h1>The final act begins after the longest call.</h1>
          <a href="#name-callboard">Call the names ↓</a>
        </div>
        <p className={styles.cue}>Stand by / Act I</p>
      </section>

      <section
        id="name-callboard"
        ref={nameRef}
        className={styles.stageNames}
        aria-label="Naming call board"
      >
        <div className={styles.stageNamesSticky}>
          <header className={styles.sceneHeader}>
            <span>Act I / The name call</span>
            <strong>Hundreds called. Thousands of readings.</strong>
          </header>
          <div className={styles.callBoard} aria-hidden="true">
            {nameCandidates.slice(0, 350).map((name, index) => (
              <span
                key={`${name}-${index}`}
                style={{ '--call': index } as CSSProperties}
              >
                <i>{String(index + 1).padStart(3, '0')}</i>
                {name}
              </span>
            ))}
          </div>
          <div className={styles.callbackRail}>
            {screeningStages.map((stage, index) => (
              <div
                key={stage.label}
                style={{ '--callback': index } as CSSProperties}
              >
                <b>Callback {index + 1}</b>
                <span>{stage.label}</span>
                <small>{stage.detail}</small>
              </div>
            ))}
          </div>
          <div className={styles.cutNotices} aria-hidden="true">
            {rejectionNotes.map((note) => (
              <span key={note}>{note}</span>
            ))}
          </div>
          <div className={styles.stageNarrative}>
            <p>The first call was crowded.</p>
            <p>Every callback tested sound, domains, marks, and memory.</p>
            <p>The house went dark before the final cue.</p>
          </div>
          {nameResolved ? (
            <div className={styles.stageNameReveal} aria-live="polite">
              <span>Final cue / name</span>
              <h2>BeeZilla.net</h2>
              <p>The one name ready to take the stage.</p>
              <small>Exploratory screening is not legal clearance.</small>
            </div>
          ) : null}
        </div>
      </section>

      <section
        ref={visualRef}
        className={styles.stageVisuals}
        aria-label="Visual rehearsals"
      >
        <div className={styles.stageVisualsSticky}>
          <header className={styles.sceneHeader}>
            <span>Act II / Rehearsal</span>
            <strong>Silhouette. Expression. Material. Repeat.</strong>
          </header>
          <div className={styles.rehearsalScrims}>
            {visualStudies.map((study, index) => (
              <figure
                key={study.src}
                style={{ '--rehearsal': index } as CSSProperties}
              >
                <Image
                  src={study.src}
                  alt={`${study.label}, an earlier visual rehearsal not selected`}
                  width={1920}
                  height={1080}
                />
                <figcaption>
                  <span>Cue {String(index + 1).padStart(2, '0')}</span>
                  {study.label}
                </figcaption>
              </figure>
            ))}
          </div>
          <div className={styles.shutters} aria-hidden="true">
            <i />
            <i />
          </div>
          {identityResolved ? (
            <div className={styles.stageIdentityReveal} aria-live="polite">
              <div>
                <span>Act III / reveal</span>
                <h2>Memorable, expressive!</h2>
                <p>Refined through iteration. Recognized in an instant.</p>
                <b className={styles.identityTarget}>Final direction locked</b>
              </div>
              <Image
                src="/brand/beezilla-pointing-white-v1.png"
                alt="The selected BeeZilla character points toward the opening-night identity statement"
                width={1204}
                height={1306}
              />
            </div>
          ) : null}
        </div>
      </section>

      {identityResolved ? <SharedProduct concept={7} /> : null}
    </main>
  );
}
