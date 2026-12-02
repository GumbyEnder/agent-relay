export const FOLDS = [4, 5, 6, 7, 8] as const;
export const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;

export type Fold = (typeof FOLDS)[number];
export type Letter = (typeof LETTERS)[number];
export type Selection = Record<Fold, Letter>;

export const STORAGE_KEY = 'beezilla-hive-gallery-v1';

export function defaultSelection(): Selection {
  return { 4: 'A', 5: 'A', 6: 'A', 7: 'A', 8: 'A' };
}

export function assetPath(fold: Fold, letter: Letter): string {
  return `/brand/options/${fold}${letter}.webp`;
}

function readLetter(value: unknown): Letter | undefined {
  if (typeof value !== 'string') return undefined;
  const upper = value.toUpperCase();
  return LETTERS.includes(upper as Letter) ? (upper as Letter) : undefined;
}

export function readSelection(search: string, stored: unknown): Selection {
  const params = new URLSearchParams(search);
  const saved = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const selection = defaultSelection();
  for (const fold of FOLDS) {
    selection[fold] = readLetter(params.get(`f${fold}`)) ?? readLetter(saved[fold]) ?? 'A';
  }
  return selection;
}

export function selectionSearch(search: string, selection: Selection): string {
  const params = new URLSearchParams(search);
  for (const fold of FOLDS) params.set(`f${fold}`, selection[fold]);
  return params.toString();
}

export function selectionSummary(selection: Selection): string {
  return FOLDS.map((fold) => `${fold}${selection[fold]}`).join(' · ');
}

export function adjacentLetter(letter: Letter, direction: -1 | 1): Letter {
  return LETTERS[(LETTERS.indexOf(letter) + direction + LETTERS.length) % LETTERS.length];
}
