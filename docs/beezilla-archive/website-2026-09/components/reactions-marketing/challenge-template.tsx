'use client';
import {useEffect,useRef,useState} from 'react';
import {Copy,X} from 'lucide-react';
import s from './challenge-template.module.css';
type Round={headline:string;rules:readonly string[];prompt:string};
export function ChallengeTemplate({round}:{round:Round}){
 const [open,setOpen]=useState(false),[theme,setTheme]=useState(''),[rules,setRules]=useState(''),[inputs,setInputs]=useState(''),[copied,setCopied]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null),opener=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(!open){dialog.current?.close();return;}const overflow=document.body.style.overflow;dialog.current?.showModal();document.body.style.overflow='hidden';return()=>{document.body.style.overflow=overflow;opener.current?.focus({preventScroll:true})};},[open]);
 const template=`CHALLENGE\n${theme}\n\nSTARTING INPUTS\n${inputs||'[Add your starting project, files, references or context.]'}\n\nRULES\n${rules}\n\nHOW TO ENTER\nPost one complete prompt as a comment. Vote for the prompt you want to see made.\n\nMANUAL BUILD\nAfter voting closes, take the top-voted prompt. Paste it into your AI with the starting inputs above. Build and test it, then share the result and credit the prompt author. Keep the result as the starting point for the next round.`;
 const launch=()=>{setTheme(round.headline);setRules(round.rules.map(x=>`• ${x}`).join('\n'));setInputs('');setCopied(false);setOpen(true)};
 return <aside className={s.sidebar} aria-label="Example Reddit community sidebar">
   <header><b>r/</b><strong>BestPromptGetsMade</strong></header><p>Your theme. Your inputs. The community’s next idea.</p>
   <button ref={opener} type="button" onClick={launch}>Start Your Own Challenge</button><small>Copy a prompt template to get started.</small>
   <dialog ref={dialog} className={s.dialog} aria-labelledby="challenge-template-title" onCancel={()=>setOpen(false)} onClose={()=>setOpen(false)}><header><h2 id="challenge-template-title">Your challenge template</h2><button type="button" aria-label="Close challenge template" onClick={()=>setOpen(false)}><X/></button></header><div className={s.form}>
     <label>Theme<input value={theme} onChange={e=>{setTheme(e.target.value);setCopied(false)}}/></label>
     <label>Your starting inputs<textarea rows={3} value={inputs} placeholder="Your project, files, references or context" onChange={e=>{setInputs(e.target.value);setCopied(false)}}/></label>
     <label>Rules<textarea rows={3} value={rules} onChange={e=>{setRules(e.target.value);setCopied(false)}}/></label>
     <label>Ready-to-use template<textarea className={s.result} rows={9} readOnly value={template}/></label>
     <button type="button" className={s.copy} onClick={async()=>{try{await navigator.clipboard.writeText(template);setCopied(true)}catch{const field=dialog.current?.querySelector<HTMLTextAreaElement>('textarea[readonly]');field?.focus();field?.select();}}}><Copy size={18}/>{copied?'Template copied':'Copy prompt template'}</button><p role="status">{copied?'Ready to paste into your own challenge.':'Edit the fields, then copy. You choose and submit the winning prompt yourself.'}</p>
   </div></dialog>
 </aside>
}
