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

export function Searchlight() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useDualJourneyProgress(
    nameRef,
    visualRef,
    0.9,
    0.91,
  );

  return (
    <main
      id="iteration-top"
      className={`${shared.iteration} ${styles.concept} ${styles.searchlight}`}
    >
      <a className={shared.skipLink} href="#search-field">
        Skip to the journey
      </a>
      <ReviewSwitcher current={3} />

      <section className={styles.searchlightPrologue}>
        <p className={styles.kicker}>Concept 03 / Searchlight</p>
        <div className={styles.beamOrigin} aria-hidden="true" />
        <div>
          <span>Most names disappear in the dark.</span>
          <h1>Keep looking until one can hold the light.</h1>
          <a href="#search-field">Begin the search ↓</a>
        </div>
        <small>Hundreds of candidates / thousands of passes</small>
      </section>

      <section
        id="search-field"
        ref={nameRef}
        className={styles.searchNames}
        aria-label="Cinematic naming search"
      >
        <div className={styles.searchNamesSticky}>
          <header className={styles.sceneHeader}>
            <span>01 / Search the field</span>
            <strong>The light keeps moving.</strong>
          </header>
          <div className={styles.nameLandscape} aria-hidden="true">
            {nameCandidates.slice(0, 360).map((name, index) => (
              <span
                key={`${name}-${index}`}
                style={{ '--name': index } as CSSProperties}
              >
                {name}
              </span>
            ))}
          </div>
          <div className={styles.searchBeam} aria-hidden="true" />
          <div className={styles.searchChecks}>
            {screeningStages.map((stage, index) => (
              <span
                key={stage.label}
                style={{ '--check': index } as CSSProperties}
              >
                <b>{stage.label}</b>
                <small>{stage.detail}</small>
              </span>
            ))}
          </div>
          <div className={styles.searchCuts} aria-hidden="true">
            {rejectionNotes.map((note) => (
              <span key={note}>{note}</span>
            ))}
          </div>
          <div className={styles.searchStatements}>
            <p>The obvious names passed through first.</p>
            <p>The light stopped for sound, spelling, domains, and marks.</p>
            <p>Near-finalists still had to be remembered.</p>
          </div>
          {nameResolved ? (
            <div className={styles.searchNameReveal} aria-live="polite">
              <span>The light held</span>
              <h2>BeeZilla.net</h2>
              <p>One clear signal after the noise.</p>
              <small>
                Preliminary research informed the choice; it is not legal
                clearance.
              </small>
            </div>
          ) : null}
        </div>
      </section>

      <section
        ref={visualRef}
        className={styles.searchVisuals}
        aria-label="Search through visual directions"
      >
        <div className={styles.searchVisualsSticky}>
          <header className={styles.sceneHeader}>
            <span>02 / Search for the face</span>
            <strong>Fragments first. Recognition last.</strong>
          </header>
          <div className={styles.lightPlates}>
            {visualStudies.map((study, index) => (
              <figure
                key={study.src}
                style={{ '--plate': index } as CSSProperties}
              >
                <Image
                  src={study.src}
                  alt={`${study.label}, an earlier visual direction not selected`}
                  width={1920}
                  height={1080}
                />
                <figcaption>{study.label} / passed over</figcaption>
              </figure>
            ))}
          </div>
          <div className={styles.identityBeam} aria-hidden="true" />
          {identityResolved ? (
            <div className={styles.daybreakReveal} aria-live="polite">
              <div>
                <span>Daybreak / final direction</span>
                <h2>Memorable, expressive!</h2>
                <p>Refined through iteration. Recognized in an instant.</p>
                <b className={styles.identityTarget}>Final direction locked</b>
              </div>
              <Image
                src="/brand/beezilla-pointing-white-v1.png"
                alt="The selected BeeZilla character points toward the final identity statement"
                width={1204}
                height={1306}
              />
            </div>
          ) : null}
        </div>
      </section>

      {identityResolved ? <SharedProduct concept={3} /> : null}
    </main>
  );
}
