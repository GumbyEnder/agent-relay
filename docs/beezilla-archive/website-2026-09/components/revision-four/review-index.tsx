import { journeyDirections, siteDirections } from '@/lib/revision-four-data';
import styles from './review-index.module.css';

const historical = [
  ['1', 'Signal Filter', 'Highest impact and strongest final-name surprise.'],
  ['2', 'Hex Archive', 'Most readable names and clearest process.'],
  ['3', 'Searchlight', 'A cinematic beam searches the field.'],
  ['4', 'Long Proof', 'An editorial record of the work.'],
  ['5', 'Dead Reckoning', 'A plotted route through rejected options.'],
  ['6', 'Core Sample', 'The search compresses through visible strata.'],
  ['7', 'Opening Night', 'A dark-to-light reveal with theatrical timing.'],
] as const;

export function ReviewIndex() {
  return (
    <main className={styles.review}>
      <header>
        <p>Private review desk</p>
        <h1>Ten ways to tell the journey.</h1>
        <span>Seven preserved versions. Three new corrections.</span>
      </header>

      <section aria-labelledby="historical-title">
        <div className={styles.sectionTitle}>
          <span>Historical</span>
          <h2 id="historical-title">The earlier seven</h2>
        </div>
        <div className={styles.cardGrid}>
          {historical.map(([id, title, description]) => (
            <a key={id} href={`/archive/${id}`}>
              <i>{id}</i>
              <strong>{title}</strong>
              <span>{description}</span>
              <b aria-hidden="true">Open →</b>
            </a>
          ))}
        </div>
      </section>

      <section aria-labelledby="new-title">
        <div className={styles.sectionTitle}>
          <span>New</span>
          <h2 id="new-title">Three corrected directions</h2>
        </div>
        <div className={`${styles.cardGrid} ${styles.newGrid}`}>
          {journeyDirections.map((journey) => (
            <a key={journey.id} href={`/journeys/${journey.id}`}>
              <i>{journey.id.toUpperCase()}</i>
              <strong>{journey.title}</strong>
              <span>{journey.short}</span>
              <b aria-hidden="true">Open →</b>
            </a>
          ))}
        </div>
      </section>

      <section aria-labelledby="site-title" className={styles.siteReview}>
        <div className={styles.sectionTitle}>
          <span>Destination</span>
          <h2 id="site-title">Seven website directions</h2>
        </div>
        <nav aria-label="Actual website directions">
          {siteDirections.map((site) => (
            <a key={site.number} href={`/iterations/${site.number}`} title={site.title}>
              {site.number}
            </a>
          ))}
        </nav>
      </section>
    </main>
  );
}
