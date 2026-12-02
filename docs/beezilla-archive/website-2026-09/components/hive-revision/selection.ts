export const EDITIONS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
export const FOLDS = [5, 6, 8] as const;
export type Edition = typeof EDITIONS[number];
export type Fold = typeof FOLDS[number];
export type Choices = Record<Fold, Edition>;
export const DEFAULT_CHOICES: Choices = {5:'A',6:'D',8:'A'};
export const STORAGE = 'beezilla-hive-revision-2';
export const isEdition = (value: unknown): value is Edition => EDITIONS.includes(value as Edition);
export const uniform = (edition: Edition): Choices => ({5:edition,6:edition,8:edition});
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
  query.set('hiveRevision','2');
  const shared = FOLDS.every(fold => choices[fold] === choices[5]);
  if (shared) query.set('edition',choices[5]); else query.delete('edition');
  query.delete('r4');
  for (const fold of FOLDS) query.set(`r${fold}`,choices[fold]);
  return query.toString();
}
export const summary = (choices: Choices) => `R2 · 4 sequence · 5${choices[5]} · 6${choices[6]} · 7H · 8${choices[8]}`;
export const adjacent = (edition: Edition, step:number): Edition => EDITIONS[(EDITIONS.indexOf(edition)+step+7)%7];
