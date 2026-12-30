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

export function HexArchive() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useDualJourneyProgress(
    nameRef,
    visualRef,
    0.91,
    0.92,
  );
  const records = nameCandidates.slice(0, 324);

  return (
    <main
      id="iteration-top"
      className={`${shared.iteration} ${styles.concept} ${styles.archive}`}
    >
      <a className={shared.skipLink} href="#archive-records">
        Skip to the journey
      </a>
      <ReviewSwitcher current={2} />

      <section className={styles.archivePrologue}>
        <div className={styles.archiveFrame} aria-hidden="true" />
        <p className={styles.kicker}>Concept 02 / Hex archive</p>
        <div>
          <span>Every route kept on record.</span>
          <h1>The answer sits behind every door I closed.</h1>
          <a href="#archive-records">Open the archive ↓</a>
        </div>
        <ol aria-label="Journey order">
          <li>Names</li>
          <li>Images</li>
          <li>Product</li>
        </ol>
      </section>

      <section
        id="archive-records"
        ref={nameRef}
        className={styles.archiveNames}
        aria-label="Naming archive"
      >
        <div className={styles.archiveNamesSticky}>
          <header className={styles.sceneHeader}>
            <span>01 / Naming records</span>
            <strong>324 visible records / thousands of passes</strong>
          </header>

          <div className={styles.archiveCells} aria-hidden="true">
            {records.map((name, index) => (
              <span
                key={`${name}-${index}`}
                style={{ '--record': index } as CSSProperties}
              >
                <i>{String(index + 1).padStart(3, '0')}</i>
                {name}
              </span>
            ))}
          </div>

          <div className={styles.archiveGates}>
            {screeningStages.map((stage, index) => (
              <div
                key={stage.label}
                style={{ '--gate': index } as CSSProperties}
              >
                <b>{String(index + 1).padStart(2, '0')}</b>
                <span>{stage.label}</span>
                <small>{stage.detail}</small>
              </div>
            ))}
          </div>

          <div className={styles.archiveCaption}>
            <p>Sound. Spelling. Recall.</p>
            <p>Domain research. Preliminary mark screening.</p>
            <p>One sealed chamber remained.</p>
          </div>

          {nameResolved ? (
            <div className={styles.archiveNameReveal} aria-live="polite">
              <div className={styles.trueHex}>
                <span>Final record / selected</span>
                <h2>BeeZilla.net</h2>
              </div>
              <p>Memorable after one hearing. Built to carry a character.</p>
              <small>Exploratory screening is not legal clearance.</small>
            </div>
          ) : null}
        </div>
      </section>

      <section
        ref={visualRef}
        className={styles.archiveVisuals}
        aria-label="Visual identity archive"
      >
        <div className={styles.archiveVisualsSticky}>
          <header className={styles.sceneHeader}>
            <span>02 / Visual records</span>
            <strong>The face stayed sealed until the system held.</strong>
          </header>
          <div className={styles.specimenVault}>
            {visualStudies.map((study, index) => (
              <figure
                key={study.src}
                style={{ '--record': index } as CSSProperties}
              >
                <Image
                  src={study.src}
                  alt={`${study.label}, an earlier visual direction not selected`}
                  width={1920}
                  height={1080}
                />
                <figcaption>
                  <span>Plate {String(index + 1).padStart(2, '0')}</span>
                  <strong>{study.label}</strong>
                  <i>Archived</i>
                </figcaption>
              </figure>
            ))}
          </div>

          {identityResolved ? (
            <div className={styles.archiveIdentityReveal} aria-live="polite">
              <div>
                <span>Final vault / open</span>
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

      {identityResolved ? <SharedProduct concept={2} /> : null}
    </main>
  );
}
