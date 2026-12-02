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

export function DeadReckoning() {
  const nameRef = useRef<HTMLElement>(null);
  const visualRef = useRef<HTMLElement>(null);
  const { nameResolved, identityResolved } = useDualJourneyProgress(
    nameRef,
    visualRef,
    0.91,
    0.92,
  );

  return (
    <main
      id="iteration-top"
      className={`${shared.iteration} ${styles.concept} ${styles.map}`}
    >
      <a className={shared.skipLink} href="#name-map">
        Skip to the journey
      </a>
      <ReviewSwitcher current={5} />

      <section className={styles.mapPrologue}>
        <p className={styles.kicker}>Concept 05 / Dead reckoning</p>
        <div className={styles.mapGrid} aria-hidden="true" />
        <div>
          <span>No straight road led to the name.</span>
          <h1>Plot every route. Follow the one that stays true.</h1>
          <a href="#name-map">Enter the field ↓</a>
        </div>
        <p className={styles.coordinate}>00° / Destination withheld</p>
      </section>

      <section
        id="name-map"
        ref={nameRef}
        className={styles.mapNames}
        aria-label="Cartographic naming journey"
      >
        <div className={styles.mapNamesSticky}>
          <header className={styles.sceneHeader}>
            <span>01 / The naming field</span>
            <strong>Hundreds of coordinates. Thousands of routes.</strong>
          </header>
          <div className={styles.mapLabels} aria-hidden="true">
            {nameCandidates.slice(0, 336).map((name, index) => (
              <span
                key={`${name}-${index}`}
                style={{ '--point': index } as CSSProperties}
              >
                {name}
              </span>
            ))}
          </div>
          <svg
            className={styles.nameRoute}
            viewBox="0 0 1200 720"
            aria-hidden="true"
          >
            <path d="M32 640L186 528 130 408 358 344 434 468 586 404 694 232 842 318 970 148 1168 76" />
            {[
              ['32', '640'],
              ['186', '528'],
              ['130', '408'],
              ['358', '344'],
              ['434', '468'],
              ['586', '404'],
              ['694', '232'],
              ['842', '318'],
              ['970', '148'],
              ['1168', '76'],
            ].map(([x, y]) => (
              <circle key={`${x}-${y}`} cx={x} cy={y} r="7" />
            ))}
          </svg>
          <ol className={styles.mapWaypoints}>
            {screeningStages.map((stage, index) => (
              <li
                key={stage.label}
                style={{ '--waypoint': index } as CSSProperties}
              >
                <b>{String(index + 1).padStart(2, '0')}</b>
                <span>{stage.label}</span>
                <small>{stage.detail}</small>
              </li>
            ))}
          </ol>
          <div className={styles.mapNarrative}>
            <p>Most routes ended early.</p>
            <p>Promising routes doubled back through domains and marks.</p>
            <p>The final coordinate stayed unlabelled.</p>
          </div>
          {nameResolved ? (
            <div className={styles.mapNameReveal} aria-live="polite">
              <span>Destination / reached</span>
              <h2>BeeZilla.net</h2>
              <p>One name remained after the map went quiet.</p>
              <small>Exploratory screening is not legal clearance.</small>
            </div>
          ) : null}
        </div>
      </section>

      <section
        ref={visualRef}
        className={styles.mapVisuals}
        aria-label="Character survey atlas"
      >
        <div className={styles.mapVisualsSticky}>
          <header className={styles.sceneHeader}>
            <span>02 / Character survey</span>
            <strong>Every layer had to align.</strong>
          </header>
          <div className={styles.surveyAtlas}>
            {visualStudies.map((study, index) => (
              <figure
                key={study.src}
                style={{ '--survey': index } as CSSProperties}
              >
                <Image
                  src={study.src}
                  alt={`${study.label}, an earlier character survey not selected`}
                  width={1920}
                  height={1080}
                />
                <figcaption>
                  <span>Grid {String(index + 1).padStart(2, '0')}</span>
                  {study.label}
                </figcaption>
              </figure>
            ))}
          </div>
          <div className={styles.surveyCrosshair} aria-hidden="true" />
          {identityResolved ? (
            <div className={styles.mapIdentityReveal} aria-live="polite">
              <div>
                <span>Layers aligned</span>
                <h2>Memorable, expressive!</h2>
                <p>Refined through iteration. Recognized in an instant.</p>
                <b className={styles.identityTarget}>Final direction locked</b>
              </div>
              <Image
                src="/brand/beezilla-pointing-white-v1.png"
                alt="The selected BeeZilla character points toward the aligned identity statement"
                width={1204}
                height={1306}
              />
            </div>
          ) : null}
        </div>
      </section>

      {identityResolved ? <SharedProduct concept={5} /> : null}
    </main>
  );
}
