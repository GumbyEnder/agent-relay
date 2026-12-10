'use client';

import type { RefObject } from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}

function progressFor(element: HTMLElement | null) {
  if (!element) return 0;
  const rect = element.getBoundingClientRect();
  const distance = Math.max(1, rect.height - window.innerHeight);
  return clamp(-rect.top / distance);
}

function subscribeToReducedMotion(callback: () => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function reducedMotionSnapshot() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useDualJourneyProgress(
  nameRef: RefObject<HTMLElement | null>,
  visualRef: RefObject<HTMLElement | null>,
  nameThreshold = 0.9,
  identityThreshold = 0.91,
) {
  const reducedMotion = useSyncExternalStore(
    subscribeToReducedMotion,
    reducedMotionSnapshot,
    () => false,
  );
  const [nameResolved, setNameResolved] = useState(false);
  const [identityResolved, setIdentityResolved] = useState(false);

  useEffect(() => {
    let frame = 0;
    let lastName = false;
    let lastIdentity = false;

    const update = () => {
      frame = 0;
      const nameProgress = progressFor(nameRef.current);
      const visualProgress = progressFor(visualRef.current);

      nameRef.current?.style.setProperty(
        '--name-progress',
        String(nameProgress),
      );
      visualRef.current?.style.setProperty(
        '--identity-progress',
        String(visualProgress),
      );

      const showName = nameProgress >= nameThreshold;
      const showIdentity = visualProgress >= identityThreshold;

      if (showName !== lastName) {
        lastName = showName;
        setNameResolved(showName);
      }
      if (showIdentity !== lastIdentity) {
        lastIdentity = showIdentity;
        setIdentityResolved(showIdentity);
      }
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    frame = window.requestAnimationFrame(update);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);

    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [identityThreshold, nameRef, nameThreshold, reducedMotion, visualRef]);

  return { identityResolved, nameResolved, reducedMotion };
}
