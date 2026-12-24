import Image from 'next/image';
import s from './skill-benefits.module.css';

export const BENEFIT_LAYOUTS = [
  {id:'image-a',code:'Skills · A',name:'Gold highlight · four choices',src:'/brand/revision-8/skill-a.webp'},
  {id:'image-b',code:'Skills · B',name:'Standing BeeZilla · open layout',src:'/brand/revision-8/skill-b.webp'},
  {id:'image-c',code:'Skills · C',name:'Center stage · framed choices',src:'/brand/revision-8/skill-c.webp'},
  {id:'certificate',code:'Skills · Earlier image',name:'Original certificate',src:'/brand/marketing-revision-7/skill-congratulations.webp'},
] as const;
export type BenefitLayout=typeof BENEFIT_LAYOUTS[number]['id'];
export function readBenefitLayout(search:string):BenefitLayout {
  const requested=new URLSearchParams(search).get('benefitLayout');
  return BENEFIT_LAYOUTS.find(item=>item.id===requested)?.id??'image-a';
}
export const benefitImage=(layout:BenefitLayout)=>BENEFIT_LAYOUTS.find(item=>item.id===layout)!.src;
export function SkillBenefits({layout,onEnlarge}:{layout:BenefitLayout;onEnlarge?:(button:HTMLButtonElement)=>void}){
 return <section id="revision-fold-benefits" data-revision-fold="benefits" data-benefit-layout={layout} className={s.imageSection} aria-label="Congratulations, you just mastered a new skill. What would you like to do with it?"><button type="button" aria-label="Enlarge skill choices" onClick={e=>onEnlarge?.(e.currentTarget)}><Image unoptimized src={benefitImage(layout)} width={1672} height={941} alt="Congratulations, you just mastered a new skill. BeeZilla holds a framed certificate. Keep it private: only you can use it. Trade for Honey: earn Honey per use, for non-commercial trade. Sell access: get paid per use, your skill stays private. Share freely: anyone can use, download and improve it."/></button></section>;
}
export function HoneyArtwork({zoom=false}:{zoom?:boolean}){return <div className={s.honeyArtwork} data-current-honey data-detail={zoom||undefined}><Image unoptimized src="/brand/revision-10/paid-skills.webp" width={1672} height={941} alt="Get paid for your skills. Sell skill access. Earn money through your expertise without giving it away using the power of The Hive. BeeZilla holds an unmarked gold coin beside stacks of coins."/></div>}
