'use client';

import { useEffect } from 'react';
import type { ReactNode } from 'react';
import Image from 'next/image';
import { boardArtwork, openReviewImage, readReviewBoard, scrollToBoard, useReviewSearch } from '../hive-revision-4/review-state';
import styles from './board-variations.module.css';

export function BoardVariations({ children }: { children: ReactNode }) {
  const search = useReviewSearch();
  const state = readReviewBoard(search ?? '');
  const artwork = boardArtwork(search ?? '');

  useEffect(() => {
    if (!state.enabled) return;
    let frame = 0;
    let cancelled = false;
    const restoreAnchor = () => {
      if (location.hash !== '#board-variations') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!cancelled) scrollToBoard(); });
    };
    restoreAnchor();
    void document.fonts.ready.then(() => { if (!cancelled) restoreAnchor(); });
    addEventListener('hashchange', restoreAnchor);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      removeEventListener('hashchange', restoreAnchor);
    };
  }, [state.enabled]);

  if (!state.enabled) return children;

  return (
    <div id="board-variations" className={styles.board} data-board-variations={artwork.id}>
      <button
        type="button"
        className={styles.imageSurface}
        aria-label={`Enlarge board design ${artwork.code}`}
        onClick={event => openReviewImage('3', event.currentTarget)}
      >
        {artwork.id === 'original-3' ? children : (
          <Image
            unoptimized
            src={artwork.src}
            alt={`${artwork.code}. Watch the work move on the BeeZilla task board.`}
            width={1672}
            height={941}
            loading="eager"
            decoding="async"
            draggable={false}
          />
        )}
      </button>
    </div>
  );
}
