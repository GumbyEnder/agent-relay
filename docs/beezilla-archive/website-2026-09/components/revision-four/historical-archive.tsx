import type { ReactNode } from 'react';
import { JourneyReviewSwitcher } from './journey-review-switcher';
import styles from './review-tools.module.css';

export function HistoricalArchive({
  current,
  children,
}: {
  current: number;
  children: ReactNode;
}) {
  return (
    <div className={styles.archiveShell}>
      <JourneyReviewSwitcher current={{ kind: 'historical', id: current }} />
      {children}
    </div>
  );
}
