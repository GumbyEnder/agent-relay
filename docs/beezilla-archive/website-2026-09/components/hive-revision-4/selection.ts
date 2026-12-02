export const EDITIONS = ['A','B','C','D','E','F','G'] as const;
export const HIVE_EDITIONS = [...EDITIONS,'H','I','J','K','L','M','N','O','P','Q'] as const;
export type Edition = typeof EDITIONS[number];
export type HiveEdition = typeof HIVE_EDITIONS[number];
export const FOLDS = ['4.1','4.2','6','7'] as const;
export type Fold = typeof FOLDS[number];
export type Choices = Record<Fold,HiveEdition>;
export const DEFAULT_CHOICES: Choices = {'4.1':'F','4.2':'F','6':'A','7':'A'};
export const STORAGE = 'beezilla-hive-revision-4';
export const options = (fold:Fold):readonly HiveEdition[] => fold==='7'?HIVE_EDITIONS:EDITIONS;
const valid = (fold:Fold,value:unknown):value is HiveEdition => options(fold).includes(value as HiveEdition);
const parameter = (fold:Fold) => `r${fold.replace('.','')}`;
export const uniform = (edition:Edition):Choices => ({'4.1':edition,'4.2':edition,'6':edition,'7':edition});
export function readChoices(search:string,saved:unknown,defaults:Choices=DEFAULT_CHOICES):Choices {
  const query=new URLSearchParams(search), edition=query.get('edition');
  const stored=saved&&typeof saved==='object'?saved as Record<string,unknown>:{};
  const result={...defaults};
  for(const fold of FOLDS){
    const specific=query.get(parameter(fold));
    result[fold]=valid(fold,specific)?specific:EDITIONS.includes(edition as Edition)?edition as Edition:valid(fold,stored[fold])?stored[fold]:defaults[fold];
  }
  return result;
}
export function choicesSearch(search:string,choices:Choices):string {
  const query=new URLSearchParams(search);query.set('hiveRevision','4');
  const shared=FOLDS.every(f=>choices[f]===choices['6']);
  if(shared)query.set('edition',choices['6']);else query.delete('edition');
  for(const key of ['r4','r5','r8'])query.delete(key);
  for(const fold of FOLDS)query.set(parameter(fold),choices[fold]);
  return query.toString();
}
export const summary=(c:Choices)=>`R4 · 4.1${c['4.1']} · 4.2${c['4.2']} · 5A · 6${c['6']} · 7${c['7']} · Honey 7H · Footer E`;
export function stepFold(choices:Choices,fold:Fold,step:number):Choices {
  const editions=options(fold),index=editions.indexOf(choices[fold]);
  const next=((Math.max(0,index)+step)%editions.length+editions.length)%editions.length;
  return {...choices,[fold]:editions[next]};
}
