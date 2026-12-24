'use client';

import Link from 'next/link';
import type { JourneyDirection } from '@/lib/revision-four-data';
import styles from './review-tools.module.css';

type Current =
  | { kind: 'historical'; id: number }
  | { kind: 'new'; id: JourneyDirection };

export function JourneyReviewSwitcher({ current }: { current: Current }) {
  return (
    <nav className={styles.journeyNav} aria-label="Journey comparison">
      <Link className={styles.indexLink} href="/review">
        All
      </Link>
      <span className={styles.groupLabel}>Old</span>
      {[1, 2, 3, 4, 5, 6, 7].map((id) => (
        <Link
          key={id}
          href={`/archive/${id}`}
          aria-current={
            current.kind === 'historical' && current.id === id
              ? 'page'
              : undefined
          }
          title={`Historical journey ${id}`}
        >
          {id}
        </Link>
      ))}
      <span className={styles.groupLabel}>New</span>
      {(['a', 'b', 'c'] as const).map((id) => (
        <Link
          key={id}
          href={`/journeys/${id}`}
          aria-current={
            current.kind === 'new' && current.id === id ? 'page' : undefined
          }
          title={`New journey ${id.toUpperCase()}`}
        >
          {id.toUpperCase()}
        </Link>
      ))}
    </nav>
  );
}
