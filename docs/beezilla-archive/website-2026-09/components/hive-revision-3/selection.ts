export const EDITIONS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
export const FOLDS = [6, 8] as const;
export type Edition = typeof EDITIONS[number];
export type Fold = typeof FOLDS[number];
export type Choices = Record<Fold, Edition>;
export const DEFAULT_CHOICES: Choices = {6:'A',8:'A'};
export const STORAGE = 'beezilla-hive-revision-3';
export const isEdition = (value: unknown): value is Edition => EDITIONS.includes(value as Edition);
export const uniform = (edition: Edition): Choices => ({6:edition,8:edition});
export function readChoices(search: string, saved: unknown): Choices {
  const query = new URLSearchParams(search);
  const edition = query.get('edition');
  const stored = saved && typeof saved === 'object' ? saved as Record<string,unknown> : {};
  const choices = uniform(isEdition(edition) ? edition : 'A');
  for (const fold of FOLDS) {
    const specific = query.get(`r${fold}`);
    choices[fold] = isEdition(specific) ? specific : isEdition(edition) ? edition : isEdition(stored[fold]) ? stored[fold] : DEFAULT_CHOICES[fold];
  }
  return choices;
}
export function choicesSearch(search: string, choices: Choices): string {
  const query = new URLSearchParams(search);
  query.set('hiveRevision','3');
  const shared = FOLDS.every(fold => choices[fold] === choices[6]);
  if (shared) query.set('edition',choices[6]); else query.delete('edition');
  query.delete('r4'); query.delete('r5');
  for (const fold of FOLDS) query.set(`r${fold}`,choices[fold]);
  return query.toString();
}
export const summary = (choices: Choices) => `R3 · 4 sequence · 5H · 6${choices[6]} · 7H · 8${choices[8]}`;
export const adjacent = (edition: Edition, step:number): Edition => EDITIONS[(EDITIONS.indexOf(edition)+step+7)%7];
