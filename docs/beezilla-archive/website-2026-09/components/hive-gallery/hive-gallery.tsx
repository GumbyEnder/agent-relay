'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import Image from 'next/image';
import { ChevronDown, ChevronLeft, ChevronRight, Copy, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  adjacentLetter, assetPath, defaultSelection, FOLDS, LETTERS, readSelection,
  selectionSearch, selectionSummary, STORAGE_KEY,
} from './selection';
import type { Fold, Letter } from './selection';
import s from './hive-gallery.module.css';

const SECTIONS: Record<Fold, { name: string; alt: string }> = {
  4: {
    name: 'Control your expertise',
    alt: 'Control your expertise. Building your skills — secret recipe — takes a lifetime. AI takes seconds to copy them. AI companies gather your data and sell your skills for cheap. BeeZilla puts you in control of your expertise.',
  },
  5: {
    name: 'Choose a mode',
    alt: 'Choose a mode. Full lockdown. Everything stays local. Zero data retention inference. Advocate mode. Local bee prices what you’re good at. Finds opportunities to sell or trade your expertise/inference. Open mode. Shares all skills & inference with all other BeeZilla instances freely. Benefit from free skills & inference from other open instances.',
  },
  6: {
    name: 'Advocate / Open',
    alt: 'Advocate mode. Sell your excess AI inference. Find buyers for your expertise. Open mode. Route requests via other instances. Bee borrows expertise from all other open instances.',
  },
  7: {
    name: 'Honey money',
    alt: 'Honey money. Honey: earn by helping. Spend to get help. All trade in The Hive happens seamlessly using Honey. When you want to turn Honey into money simply have Bee sell it. Coming soon.',
  },
  8: {
    name: 'Footer',
    alt: 'Power to the people. Open source. Local. Connected.',
  },
};

function storedSelection(): unknown {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'); }
  catch { return null; }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* Report denied clipboard access in the control. */ }
  return false;
}

export type HiveGalleryProps = {
  /** Wrap the selected section 6 image in the native fingerprint / hexagon reveal. */
  wrapSection6?: (image: ReactNode) => ReactNode;
  className?: string;
};

export function HiveGallery({ wrapSection6, className = '' }: HiveGalleryProps) {
  // Fixed server/client initial state avoids reading browser storage during hydration.
  const [selection, setSelection] = useState(defaultSelection);
  const [hydrated, setHydrated] = useState(false);
  const [activeFold, setActiveFold] = useState<Fold>(4);
  const [inGallery, setInGallery] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [previewFold, setPreviewFold] = useState<Fold | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const sectionRefs = useRef(new Map<Fold, HTMLElement>());
  const dockRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const previewTitleId = useId();

  useEffect(() => {
    const restore = () => {
      setSelection(readSelection(window.location.search, storedSelection()));
      setHydrated(true);
    };
    const frame = requestAnimationFrame(restore);
    window.addEventListener('popstate', restore);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('popstate', restore);
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(selection)); }
    catch { /* URL selections remain available when browser storage is disabled. */ }
    const next = new URL(window.location.href);
    next.search = selectionSearch(next.search, selection);
    if (next.href !== window.location.href) {
      window.history.replaceState(window.history.state, '', next);
    }
  }, [hydrated, selection]);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const viewport = window.innerHeight;
      let chosen: Fold = 4;
      let bestCoverage = -1;
      let bestDistance = Infinity;
      let galleryVisible = false;
      for (const fold of FOLDS) {
        const bounds = sectionRefs.current.get(fold)?.getBoundingClientRect();
        if (!bounds || bounds.height <= 0) continue;
        const visible = Math.max(0, Math.min(bounds.bottom, viewport) - Math.max(bounds.top, 0));
        galleryVisible ||= visible > 0;
        // Normalizing by the smaller height also lets the compact footer become active.
        const coverage = visible / Math.min(bounds.height, viewport);
        const distance = Math.abs((bounds.top + bounds.bottom) / 2 - viewport / 2);
        if (coverage > bestCoverage || (coverage === bestCoverage && distance < bestDistance)) {
          chosen = fold;
          bestCoverage = coverage;
          bestDistance = distance;
        }
      }
      const footer = sectionRefs.current.get(8)?.getBoundingClientRect();
      if (footer && footer.bottom <= viewport + 2 && footer.bottom > 0 &&
          window.scrollY + viewport >= document.documentElement.scrollHeight - 2) chosen = 8;
      setActiveFold(chosen);
      setInGallery(galleryVisible);
      if (!galleryVisible) setExpanded(false);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    sectionRefs.current.forEach((element) => resizeObserver?.observe(element));
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !dockRef.current?.contains(event.target)) setExpanded(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [expanded]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (previewFold === null) {
      if (dialog.open) dialog.close();
      return;
    }
    if (!dialog.open) dialog.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
      previewTriggerRef.current?.focus({ preventScroll: true });
    };
  }, [previewFold]);

  useEffect(() => {
    if (!copyStatus) return;
    const timer = window.setTimeout(() => setCopyStatus(''), 2600);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  const choose = useCallback((fold: Fold, letter: Letter) => {
    setSelection((current) => ({ ...current, [fold]: letter }));
    setCopyStatus('');
  }, []);

  const step = useCallback((fold: Fold, direction: -1 | 1) => {
    setSelection((current) => ({ ...current, [fold]: adjacentLetter(current[fold], direction) }));
    setCopyStatus('');
  }, []);

  const handleOptionKey = (event: KeyboardEvent<HTMLElement>, fold: Fold) => {
    const target = event.target;
    if (event.altKey || event.ctrlKey || event.metaKey ||
      target instanceof HTMLSelectElement || target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      step(fold, event.key === 'ArrowLeft' ? -1 : 1);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      choose(fold, event.key === 'Home' ? 'A' : 'J');
    } else if (/^[a-j]$/i.test(event.key)) {
      event.preventDefault();
      choose(fold, event.key.toUpperCase() as Letter);
    }
  };

  const jumpTo = (fold: Fold) => {
    setExpanded(false);
    sectionRefs.current.get(fold)?.scrollIntoView({ block: 'start', behavior: 'instant' });
    sectionRefs.current.get(fold)?.focus({ preventScroll: true });
  };

  const renderArt = (fold: Fold) => <figure className={s.figure}>
    <Image
      unoptimized
      src={assetPath(fold, selection[fold])}
      alt={`${SECTIONS[fold].alt} Visual concept ${fold}${selection[fold]}.`}
      width={1600}
      height={fold === 8 ? 400 : 900}
      loading={fold === 4 ? 'eager' : 'lazy'}
      decoding="async"
      className={s.art}
    />
    <button
      type="button"
      className={s.imageLabel}
      aria-label={`View ${SECTIONS[fold].name}, concept ${fold}${selection[fold]}, fullscreen`}
      onClick={(event) => { previewTriggerRef.current = event.currentTarget; setZoomed(false); setPreviewFold(fold); }}
    >
      <span>{fold}{selection[fold]}</span>
      <Maximize2 size={11} aria-hidden="true" />
    </button>
  </figure>;

  return <div className={`${s.gallery} ${className}`} data-hive-gallery>
    {FOLDS.map((fold) =>
      <section
        key={fold}
        id={`hive-gallery-${fold}`}
        ref={(element) => { if (element) sectionRefs.current.set(fold, element); else sectionRefs.current.delete(fold); }}
        className={s.section}
        data-fold={fold}
        data-option={selection[fold]}
        aria-labelledby={`hive-gallery-heading-${fold}`}
        tabIndex={-1}
      >
        <h2 id={`hive-gallery-heading-${fold}`} className={s.srOnly}>{SECTIONS[fold].name}</h2>
        {fold === 6 && wrapSection6 ? wrapSection6(renderArt(fold)) : renderArt(fold)}
      </section>
    )}

    <div
      role="toolbar"
      tabIndex={-1}
      className={s.dock}
      hidden={!inGallery}
      ref={dockRef}
      aria-label="Visual concept review"
      data-active-fold={activeFold}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.preventDefault(); setExpanded(false); toggleRef.current?.focus();
        } else handleOptionKey(event, activeFold);
      }}
    >
      {expanded && <div id={panelId} className={s.panel}>
        <div className={s.panelHeading}><span>Mix &amp; match</span><span className={s.subtle}>A–J per section</span></div>
        {FOLDS.map((fold) => <div className={s.optionRow} key={fold} data-active={activeFold === fold || undefined}>
          <button type="button" className={s.jump} onClick={() => jumpTo(fold)} aria-label={`Go to section ${fold}: ${SECTIONS[fold].name}`}>
            <span className={s.foldNumber}>{fold}</span><span>{SECTIONS[fold].name}</span>
          </button>
          <select
            value={selection[fold]}
            onChange={(event) => choose(fold, event.target.value as Letter)}
            aria-label={`${SECTIONS[fold].name}, visual option`}
            className={s.select}
          >{LETTERS.map((letter) => <option value={letter} key={letter}>{fold}{letter}</option>)}</select>
        </div>)}
        <div className={s.copyRow}>
          <span className={s.summary}>{selectionSummary(selection)}</span>
          <button type="button" className={s.copyButton} aria-label={`View current concept ${activeFold}${selection[activeFold]} fullscreen`} onClick={(event) => { previewTriggerRef.current = event.currentTarget; setZoomed(false); setPreviewFold(activeFold); }}><Maximize2 size={14} aria-hidden="true" /></button>
          <button type="button" className={s.copyButton} aria-label="Copy selected concept codes" onClick={async () => {
            setCopyStatus(await copyText(selectionSummary(selection)) ? 'Copied' : 'Copy unavailable');
          }}><Copy size={14} aria-hidden="true" /></button>
        </div>
        <output className={s.status}>{copyStatus || 'Selections are saved in the page URL.'}</output>
      </div>}
      <div className={s.rail}>
        <button type="button" className={s.arrowButton} onClick={() => step(activeFold, -1)} aria-label={`Previous option for section ${activeFold}: ${SECTIONS[activeFold].name}`}><ChevronLeft size={16} aria-hidden="true" /></button>
        <button type="button" ref={toggleRef} className={s.toggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`Concept ${activeFold}${selection[activeFold]}. ${expanded ? 'Close' : 'Open'} section choices`} onClick={() => setExpanded((value) => !value)}>
          <span>{activeFold}{selection[activeFold]}</span><ChevronDown size={12} className={expanded ? s.openChevron : undefined} aria-hidden="true" />
        </button>
        <button type="button" className={s.arrowButton} onClick={() => step(activeFold, 1)} aria-label={`Next option for section ${activeFold}: ${SECTIONS[activeFold].name}`}><ChevronRight size={16} aria-hidden="true" /></button>
      </div>
    </div>

    <dialog
      ref={dialogRef}
      className={s.preview}
      aria-labelledby={previewTitleId}
      onCancel={() => setPreviewFold(null)}
      onClose={() => setPreviewFold(null)}
    >
      {previewFold !== null && <div className={s.previewContent}>
        <div className={s.previewHeader} role="toolbar" tabIndex={-1} aria-label="Fullscreen image controls" onKeyDown={(event) => handleOptionKey(event, previewFold)}>
          <span id={previewTitleId}>{previewFold}{selection[previewFold]} · {SECTIONS[previewFold].name}</span>
          <button type="button" className={s.closeButton} aria-label={zoomed ? 'Fit image to screen' : 'Zoom image for detail'} onClick={() => setZoomed((value) => !value)}>{zoomed ? <ZoomOut size={20} aria-hidden="true" /> : <ZoomIn size={20} aria-hidden="true" />}</button>
          <button type="button" className={s.closeButton} aria-label="Close fullscreen image" onClick={() => setPreviewFold(null)}><X size={20} aria-hidden="true" /></button>
        </div>
        <div className={s.previewViewport} data-zoomed={zoomed || undefined}>
          <Image unoptimized width={1600} height={previewFold === 8 ? 400 : 900} className={s.previewArt} data-zoomed={zoomed || undefined} src={assetPath(previewFold, selection[previewFold])} alt={`${SECTIONS[previewFold].alt} Visual concept ${previewFold}${selection[previewFold]}.`} />
        </div>
      </div>}
    </dialog>
  </div>;
}

export default HiveGallery;
