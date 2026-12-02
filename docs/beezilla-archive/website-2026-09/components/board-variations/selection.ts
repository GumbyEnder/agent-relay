// Keep every unversioned review section on the same current edition.
export const isCurrentHiveRevision=(value:string|null)=>value===null||value==='4';
export const BOARD_VARIANTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
export type BoardVariation = (typeof BOARD_VARIANTS)[number];
export type BoardSelection = BoardVariation | 'original';

export function readBoardState(search: string): {
  enabled: boolean;
  selection: BoardSelection;
} {
  const query = new URLSearchParams(search);
  const requested = query.get('boardVariant');
  const selection = requested === 'original' ||
    BOARD_VARIANTS.includes(requested as BoardVariation)
    ? requested as BoardSelection
    : 'A';
  return { enabled: isCurrentHiveRevision(query.get('hiveRevision')), selection };
}

export function stepBoardSelection(
  selection: BoardSelection,
  direction: -1 | 1,
): BoardVariation {
  // The original is a comparison, separate from the seven new variations.
  if (selection === 'original') return direction === 1 ? 'A' : 'G';
  const index = BOARD_VARIANTS.indexOf(selection);
  return BOARD_VARIANTS[
    (index + direction + BOARD_VARIANTS.length) % BOARD_VARIANTS.length
  ];
}

export function boardSelectionUrl(href: string, selection: BoardSelection): URL {
  const url = new URL(href);
  url.searchParams.set('boardVariant', selection);
  return url;
}
