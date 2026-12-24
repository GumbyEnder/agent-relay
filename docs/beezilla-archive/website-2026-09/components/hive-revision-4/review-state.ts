'use client';

import { useEffect, useState } from 'react';
import { selectedArtwork } from './archive';
import { readBoardState } from '../board-variations/selection';
import { DEFAULT_CHOICES, readChoices, STORAGE } from './selection';
import type { Choices } from './selection';

export const REVIEW_CHANGE = 'beezilla:review-change';
export const REVIEW_PREVIEW = 'beezilla:review-preview';
export type AssetEdition = '4' | '5';
export const LATEST_CHOICES: Choices = { '4.1': 'E', '4.2': 'E', '6': 'A', '7': 'A' };

export function readAssetEdition(search: string): AssetEdition {
  return new URLSearchParams(search).get('assetEdition') === '4' ? '4' : '5';
}

export function readReviewChoices(search: string, saved: unknown): Choices {
  return readChoices(search, saved, readAssetEdition(search) === '5' ? LATEST_CHOICES : DEFAULT_CHOICES);
}

export function loadReviewChoices(search: string): Choices {
  let saved: unknown = null;
  try {
    const storage = readAssetEdition(search) === '4' ? STORAGE : `${STORAGE}-artwork-5`;
    saved = JSON.parse(localStorage.getItem(storage) || 'null');
  } catch { /* Invalid or unavailable local preferences do not override the URL. */ }
  return readReviewChoices(search, saved);
}

export function readReviewBoard(search: string) {
  const state = readBoardState(search);
  if (!new URLSearchParams(search).has('boardVariant') && readAssetEdition(search) === '5') {
    state.selection = 'C';
  }
  return state;
}

export function legacyBoardSource(search: string): string {
  const { selection } = readReviewBoard(search);
  if (selection === 'original') return '/brand/website-journey/folds/fold-03-final.png';
  const directory = readAssetEdition(search) === '5' ? 'revision-5-feedback' : 'board-variations';
  return `/brand/${directory}/3${selection}.png`;
}
export const boardArtwork=(search:string)=>selectedArtwork(search,'3',legacyBoardSource(search));
export const boardImageSource=(search:string)=>boardArtwork(search).src;

export function openReviewImage(fold: string, opener: HTMLElement): void {
  dispatchEvent(new CustomEvent(REVIEW_PREVIEW, { detail: { fold, opener } }));
}

// Both the board and the shared dock read the same URL. Updating one review
// choice must preserve all other choices, legacy parameters, and the anchor.
export function updateReviewUrl(values: Record<string, string>): void {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  if (!url.searchParams.has('assetEdition')) url.searchParams.set('assetEdition', '5');
  history.replaceState(history.state, '', url);
  dispatchEvent(new Event(REVIEW_CHANGE));
}

export function useReviewSearch(): string | null {
  const [search, setSearch] = useState<string | null>(null);
  useEffect(() => {
    const restore = () => setSearch(location.search);
    restore();
    addEventListener('popstate', restore);
    addEventListener(REVIEW_CHANGE, restore);
    return () => {
      removeEventListener('popstate', restore);
      removeEventListener(REVIEW_CHANGE, restore);
    };
  }, []);
  return search;
}

// Include the pinned reveal distance when navigating to the board; ordinary
// scrollIntoView lands inside the opening animation on short viewports.
export function scrollToBoard(): void {
  const board = document.getElementById('board-variations');
  if (!board) return;
  const reveal = board.closest<HTMLElement>('#website-reveal');
  const canvas = reveal?.firstElementChild as HTMLElement | null;
  if (!reveal || !canvas) {
    board.scrollIntoView({ behavior: 'instant', block: 'center' });
    return;
  }
  const pinDistance = Math.max(0, reveal.offsetHeight - canvas.offsetHeight);
  const insideCanvas = board.getBoundingClientRect().top - canvas.getBoundingClientRect().top;
  const centering = Math.max(0, (innerHeight - board.getBoundingClientRect().height) / 2);
  scrollTo({ top: scrollY + reveal.getBoundingClientRect().top + pinDistance + insideCanvas - centering, behavior: 'instant' });
}
