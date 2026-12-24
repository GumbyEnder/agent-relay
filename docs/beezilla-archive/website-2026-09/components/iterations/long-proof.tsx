'use client';

import Image from 'next/image';
import type { CSSProperties } from 'react';
import { useRef } from 'react';
import { nameCandidates } from '@/lib/name-candidates';
import { screeningStages, visualStudies } from '@/lib/iteration-data';
import { useDualJourneyProgress } from './journey-runtime';
import { ReviewSwitcher } from './review-switcher';
import { SharedProduct } from './shared-product';
import shared from './iteration.module.css';
import styles from './journey-concepts.module.css';

export function LongProof() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useDualJourneyProgress(
    nameRef,
    visualRef,
    0.92,
    0.92,
  );
  const columns = Array.from({ length: 6 }, (_, column) =>
    nameCandidates.slice(0, 360).filter((_, index) => index % 6 === column),
  );

  return (
    <main
      id="iteration-top"
      className={`${shared.iteration} ${styles.concept} ${styles.proof}`}
    >
      <a className={shared.skipLink} href="#proof-galley">
        Skip to the journey
      </a>
      <ReviewSwitcher current={4} />

      <section className={styles.proofPrologue}>
        <p className={styles.kicker}>Concept 04 / The long proof</p>
        <div className={styles.cropMarks} aria-hidden="true" />
        <div>
          <span>Set it. Read it. Strike it. Repeat.</span>
          <h1>
            The final line only matters because every other line was tested.
          </h1>
          <a href="#proof-galley">Read the proof ↓</a>
        </div>
        <aside>
          <b>Hundreds</b>
          <span>of names set and reset</span>
        </aside>
      </section>

      <section
        id="proof-galley"
        ref={nameRef}
        className={styles.proofNames}
        aria-label="Editorial naming proof"
      >
        <div className={styles.proofNamesSticky}>
          <header className={styles.sceneHeader}>
            <span>Proof 01 / Names</span>
            <strong>Hundreds set in type. Thousands of passes.</strong>
          </header>
          <div className={styles.galleyColumns} aria-hidden="true">
            {columns.map((names, column) => (
              <div key={column} style={{ '--column': column } as CSSProperties}>
                {names.map((name, index) => (
                  <span key={`${name}-${index}`}>
                    <i>{String(column * 60 + index + 1).padStart(3, '0')}</i>
                    {name}
                  </span>
                ))}
              </div>
            ))}
          </div>
          <ol className={styles.proofNotes}>
            {screeningStages.map((stage, index) => (
              <li
                key={stage.label}
                style={{ '--note': index } as CSSProperties}
              >
                <b>{stage.label}</b>
                <span>{stage.detail}</span>
              </li>
            ))}
          </ol>
          <div className={styles.registrationLine} aria-hidden="true" />
          {nameResolved ? (
            <div className={styles.proofNameReveal} aria-live="polite">
              <span>Final name</span>
              <h2>BeeZilla.net</h2>
              <p>Clear enough to say once. Distinct enough to remember.</p>
              <small>Preliminary screening is not legal clearance.</small>
            </div>
          ) : null}
        </div>
      </section>

      <section
        ref={visualRef}
        className={styles.proofVisuals}
        aria-label="Editorial visual proof"
      >
        <div className={styles.proofVisualsSticky}>
          <header className={styles.sceneHeader}>
            <span>Proof 02 / Character</span>
            <strong>Every plate moved the form closer.</strong>
          </header>
          <div className={styles.proofPlates}>
            {visualStudies.map((study, index) => (
              <figure
                key={study.src}
                style={{ '--plate': index } as CSSProperties}
              >
                <Image
                  src={study.src}
                  alt={`${study.label}, an earlier visual proof not selected`}
                  width={1920}
                  height={1080}
                />
                <figcaption>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  {study.label}
                  <i>Revise</i>
                </figcaption>
              </figure>
            ))}
          </div>
          {identityResolved ? (
            <div className={styles.proofIdentityReveal} aria-live="polite">
              <div>
                <span>Approved proof</span>
                <h2>Memorable, expressive!</h2>
                <p>Refined through iteration. Recognized in an instant.</p>
                <b className={styles.identityTarget}>Final direction locked</b>
              </div>
              <Image
                src="/brand/beezilla-pointing-white-v1.png"
                alt="The selected BeeZilla character points toward the approved identity statement"
                width={1204}
                height={1306}
              />
            </div>
          ) : null}
        </div>
      </section>

      {identityResolved ? <SharedProduct concept={4} /> : null}
    </main>
  );
}
