'use client';

import { iterations, type IterationNumber } from '@/lib/iteration-data';
import styles from './review-switcher.module.css';

export function ReviewSwitcher({ current }: { current: IterationNumber }) {
  return (
    <>
      <nav className={styles.top} aria-label="Website iteration selector">
        <span className={styles.label}>Iteration</span>
        {iterations.map((iteration) => (
          <a
            key={iteration.number}
            href={`/iterations/${iteration.number}`}
            aria-current={iteration.number === current ? 'page' : undefined}
            title={`${iteration.number}: ${iteration.title}`}
          >
            {iteration.number}
          </a>
        ))}
      </nav>

      <nav className={styles.bottom} aria-label="Website iteration selector">
        <span className={styles.grip} aria-hidden="true">
          {current}
        </span>
        <span className={styles.bottomLabel}>Iterations</span>
        <span className={styles.links}>
          {iterations.map((iteration) => (
            <a
              key={iteration.number}
              href={`/iterations/${iteration.number}`}
              aria-current={iteration.number === current ? 'page' : undefined}
              title={`${iteration.number}: ${iteration.title}`}
            >
              {iteration.number}
            </a>
          ))}
        </span>
      </nav>
    </>
  );
}
