import data from './archive-data.json';

export const ARCHIVE_FOLDS = ['3','4.1','4.2','5','6','7','8'] as const;
export type ArchiveFold = typeof ARCHIVE_FOLDS[number];
export type Artwork = {id:string;code:string;fold:ArchiveFold;generation:string;title:string;kind:'image'|'cutout'|'combined'|'current-honey';src:string;width:number;height:number};
export const ARTWORK = data as Artwork[];
export const LATEST_ART:Record<ArchiveFold,string>={'3':'r6-3h','4.1':'r6-4.1d.2','4.2':'r8-4.2','5':'r4-5a','6':'r4-6a.2','7':'r4-7a.4','8':'honey-current'};
export const archiveParameter=(fold:ArchiveFold)=>`art${fold.replace('.','')}`;
export const artworkOptions=(fold:ArchiveFold)=>ARTWORK.filter(item=>item.fold===fold);
export function selectedArtwork(search:string,fold:ArchiveFold,legacySource?:string):Artwork {
  const query=new URLSearchParams(search);
  const requested=ARTWORK.find(item=>item.fold===fold&&item.id===query.get(archiveParameter(fold)));
  if(requested)return requested;
  if(fold==='8')return ARTWORK.find(item=>item.id===LATEST_ART[fold])!;
  const legacyExplicit=query.get('assetEdition')==='4'||query.has('edition')||query.has(fold==='3'?'boardVariant':`r${fold.replace('.','')}`);
  if(legacyExplicit&&legacySource){const legacy=ARTWORK.find(item=>item.fold===fold&&item.src===legacySource);if(legacy)return legacy;}
  return ARTWORK.find(item=>item.id===LATEST_ART[fold])!;
}
export function stepArtwork(search:string,fold:ArchiveFold,current:Artwork,step:-1|1):Record<string,string> {
  const list=artworkOptions(fold),index=list.findIndex(item=>item.id===current.id);
  const next=list[(index+step+list.length)%list.length];
  return artworkChange(search,fold,next.id);
}
export function artworkChange(search:string,fold:ArchiveFold,id:string):Record<string,string> {
  if(!ARTWORK.some(item=>item.fold===fold&&item.id===id))return {};
  const next:Record<string,string>={[archiveParameter(fold)]:id};
  // A historical side-by-side comparison occupies both recipe scenes. Selecting
  // an independent AI scene returns the girls to the paired default.
  if(fold==='4.2'&&selectedArtwork(search,'4.1').kind==='combined')next.art41=LATEST_ART['4.1'];
  return next;
}
export const latestArtworkParameters=()=>Object.fromEntries(ARCHIVE_FOLDS.map(fold=>[archiveParameter(fold),LATEST_ART[fold]]));
