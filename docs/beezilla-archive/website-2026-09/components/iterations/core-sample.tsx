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

export function CoreSample() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useDualJourneyProgress(
    nameRef,
    visualRef,
    0.91,
    0.92,
  );
  const bands = Array.from({ length: 7 }, (_, band) =>
    nameCandidates.slice(0, 350).filter((_, index) => index % 7 === band),
  );

  return (
    <main
      id="iteration-top"
      className={`${shared.iteration} ${styles.concept} ${styles.core}`}
    >
      <a className={shared.skipLink} href="#name-core">
        Skip to the journey
      </a>
      <ReviewSwitcher current={6} />

      <section className={styles.corePrologue}>
        <p className={styles.kicker}>Concept 06 / Core sample</p>
        <div className={styles.coreShaft} aria-hidden="true" />
        <div>
          <span>The surface was crowded.</span>
          <h1>I kept going until the signal reached bedrock.</h1>
          <a href="#name-core">Begin the descent ↓</a>
        </div>
        <small>Names → pressure → clarity</small>
      </section>

      <section
        id="name-core"
        ref={nameRef}
        className={styles.coreNames}
        aria-label="Excavation through naming layers"
      >
        <div className={styles.coreNamesSticky}>
          <header className={styles.sceneHeader}>
            <span>01 / Naming core</span>
            <strong>Hundreds of names. Thousands of compressed passes.</strong>
          </header>
          <div className={styles.strata} aria-hidden="true">
            {bands.map((names, band) => (
              <div key={band} style={{ '--band': band } as CSSProperties}>
                {names.map((name, index) => (
                  <span key={`${name}-${index}`}>{name}</span>
                ))}
              </div>
            ))}
          </div>
          <ol className={styles.depthGates}>
            {screeningStages.map((stage, index) => (
              <li
                key={stage.label}
                style={{ '--depth': index } as CSSProperties}
              >
                <b>{String((index + 1) * 100).padStart(3, '0')}m</b>
                <span>{stage.label}</span>
              </li>
            ))}
          </ol>
          <div className={styles.coreStatements}>
            <p>Generic language broke away.</p>
            <p>Sound, domains, and marks narrowed the shaft.</p>
            <p>At depth, only one signal stayed intact.</p>
          </div>
          {nameResolved ? (
            <div className={styles.coreNameReveal} aria-live="polite">
              <span>Bedrock / signal found</span>
              <h2>BeeZilla.net</h2>
              <p>Distinct enough to survive the pressure.</p>
              <small>Preliminary screening is not legal clearance.</small>
            </div>
          ) : null}
        </div>
      </section>

      <section
        ref={visualRef}
        className={styles.coreVisuals}
        aria-label="Character core analysis"
      >
        <div className={styles.coreVisualsSticky}>
          <header className={styles.sceneHeader}>
            <span>02 / Visual core</span>
            <strong>Study every layer. Keep only what belongs.</strong>
          </header>
          <div className={styles.coreTrays}>
            {visualStudies.map((study, index) => (
              <figure
                key={study.src}
                style={{ '--tray': index } as CSSProperties}
              >
                <figcaption>
                  <span>Tray {String(index + 1).padStart(2, '0')}</span>
                  <strong>{study.label}</strong>
                </figcaption>
                <Image
                  src={study.src}
                  alt={`${study.label}, an earlier visual layer not selected`}
                  width={1920}
                  height={1080}
                />
              </figure>
            ))}
          </div>
          {identityResolved ? (
            <div className={styles.coreIdentityReveal} aria-live="polite">
              <div>
                <span>Final layer / intact</span>
                <h2>Memorable, expressive!</h2>
                <p>Refined through iteration. Recognized in an instant.</p>
                <b className={styles.identityTarget}>Final direction locked</b>
              </div>
              <Image
                src="/brand/beezilla-pointing-white-v1.png"
                alt="The selected BeeZilla character points toward the final intact identity statement"
                width={1204}
                height={1306}
              />
            </div>
          ) : null}
        </div>
      </section>

      {identityResolved ? <SharedProduct concept={6} /> : null}
    </main>
  );
}
