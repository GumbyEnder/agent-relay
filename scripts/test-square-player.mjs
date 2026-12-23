// The shared player, run against a small stand-in DOM.
import {test} from 'node:test';
import a from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
const pages=fileURLToPath(new URL('../public/buzzy/',import.meta.url));
const js=fs.readFileSync(pages+'player.js','utf8');
function scene(kind='audio', wave=false){
 const handlers={}; let observe;
 class E {
  constructor(name){Object.assign(this,{localName:name,nodeType:1,children:[],attrs:{},handlers:{},parentElement:null,style:{setProperty(){}},classList:{add(){}}});}
  get childNodes(){return this.children;}
  get isConnected(){return this.localName==='body'||!!this.parentElement?.isConnected;}
  remove(){this.detach();}
  getAttribute(k){return this.attrs[k]??null;}
  setAttribute(k,v){this.attrs[k]=v;}
  hasAttribute(k){return k in this.attrs;}
  matches(s){return s.includes(this.localName+'[')&&this.hasAttribute('data-bz-player');}
  querySelectorAll(s){return this.children.flatMap(x=>[...(x.matches(s)||x.localName===s||s==='.'+x.className?[x]:[]),...x.querySelectorAll(s)]);}
  querySelector(s){return this.querySelectorAll(s)[0];}
  detach(){if(this.parentElement){this.parentElement.children=this.parentElement.children.filter(x=>x!==this);this.parentElement=null;}}
  append(...xs){for(const x of xs){x.detach();this.children.push(x);x.parentElement=this;}}
  prepend(x){x.detach();this.children.unshift(x);x.parentElement=this;}
  before(x){const p=this.parentElement;if(!p)return;x.detach();p.children.splice(p.children.indexOf(this),0,x);x.parentElement=p;}
  addEventListener(ev,fn){(this.handlers[ev]||=[]).push(fn);}
  async emit(ev,e={}){for(const fn of this.handlers[ev]||[])await fn(e);}
  async requestFullscreen(){doc.fullscreenElement=this;await this.emit('fullscreenchange');}
 }
 const host=new E('body');
 const doc={documentElement:host,fullscreenEnabled:true,fullscreenElement:null,exitFullscreen:async()=>{const old=doc.fullscreenElement;doc.fullscreenElement=null;await old.emit('fullscreenchange');},createElement:k=>new E(k),querySelectorAll:s=>host.querySelectorAll(s)};
 const win={addEventListener:(ev,cb)=>handlers[ev]=cb,removeEventListener:ev=>delete handlers[ev],BeeZillaWave:{decorate:()=>new E('canvas')}};
 const media=new E(kind);media.setAttribute('data-bz-player','');if(wave)media.setAttribute('data-bz-wave','');
 Object.assign(media,{id:'same',duration:80,currentTime:0,volume:1,paused:true,muted:false,play:async()=>{media.paused=false;await media.emit('play');},pause:async()=>{media.paused=true;await media.emit('pause');}});
 host.append(media);
 class MutationObserver{constructor(fn){observe=fn;}observe(){}}
 vm.runInNewContext(js,{window:win,document:doc,MutationObserver});
 const frame=host.children[0], panel=frame.children[1], play=panel.children[0],seek=panel.children[1].children.at(-1),extras=panel.children[3],mute=extras.children[0],volume=extras.children[1].children[0],full=extras.children[2];
 return {host,doc,win,media,frame,panel,seek,play,mute,volume,full,observe,handlers};
}
test('mount retains original audio/id and adds a single waveform once',()=>{const x=scene('audio',true);a.equal(x.frame.children[0],x.media);a.equal(x.media.id,'same');a.equal(x.host.querySelectorAll('canvas').length,1);a.equal(x.win.BeeZillaPlayer.mount(x.media).play,x.play);a.equal(x.host.querySelectorAll('canvas').length,1);});
test('play and pause update the same audio state and the button label',async()=>{const x=scene();a.equal(x.play.getAttribute('aria-label'),'Play');await x.play.emit('click');a.equal(x.play.getAttribute('aria-label'),'Pause');await x.play.emit('click');a.equal(x.play.getAttribute('aria-label'),'Play');});
test('the named native range changes media position and updates accessible elapsed time',async()=>{const x=scene();a.equal(x.seek.type,'range');a.equal(x.seek.getAttribute('aria-label'),'Playback position');x.seek.value='50';await x.seek.emit('input');a.equal(x.media.currentTime,40);await x.media.emit('seeked');a.equal(x.seek.getAttribute('aria-valuetext'),'0:40 of 1:20');});
test('volume and mute operate on media without replacing it',async()=>{const x=scene();x.volume.value='35';await x.volume.emit('input');a.equal(x.media.volume,.35);await x.mute.emit('click');await x.media.emit('volumechange');a.equal(x.media.muted,true);a.equal(x.mute.getAttribute('aria-label'),'Unmute');});
test('slider events stop before a card receives them and drag start is cancelled inside controls',async()=>{const x=scene();let stops=0,prevent=0;await x.panel.emit('pointerdown',{stopPropagation(){stops++;}});await x.panel.emit('dragstart',{stopPropagation(){stops++;},preventDefault(){prevent++;}});a.equal(stops,2);a.equal(prevent,1);});
test('fullscreen wraps video and its custom controls, then exits',async()=>{const x=scene('video');a.equal(x.media.playsInline,true);const b=x.full;a.equal(b.getAttribute('aria-label'),'Full screen');await b.emit('click');a.equal(x.doc.fullscreenElement,x.frame);a.equal(b.getAttribute('aria-label'),'Exit full screen');await b.emit('click');a.equal(x.doc.fullscreenElement,null);});

test('reparenting a mounted media moves its one panel and waveform without rebinding',()=>{
 for(const kind of ['audio','video']){
  const x=scene(kind,true),card=x.doc.createElement('div'),wave=x.panel.querySelector('canvas');
  x.host.append(card);card.append(x.media);
  x.observe([{type:'childList',target:x.frame,addedNodes:[],removedNodes:[x.media]},
             {type:'childList',target:card,addedNodes:[x.media],removedNodes:[]}]);
  a.equal(x.host.querySelectorAll('.bz-player-controls').length,1);
  a.equal(card.querySelector('.bz-player-controls'),x.panel);
  a.equal(card.querySelector('canvas'),wave);
  a.equal(x.win.BeeZillaPlayer.mount(x.media).play,x.play);
  a.equal(x.media.handlers.play.length,1);
 }
});
test('replacing a raw media child removes the stale panel; reinsertion reuses the original instance',()=>{
 for(const kind of ['audio','video']){
  const x=scene(kind,true),next=x.doc.createElement(kind);
  next.setAttribute('data-bz-player','');x.media.remove();x.frame.prepend(next);
  x.observe([{type:'childList',target:x.frame,addedNodes:[next],removedNodes:[x.media]}]);
  a.equal(x.host.querySelectorAll(kind).length,1);
  a.equal(x.host.querySelectorAll('.bz-player-controls').length,1);
  a.equal(x.frame.isConnected,false);
  const card=x.doc.createElement('div');x.host.append(card);card.append(x.media);
  x.observe([{type:'childList',target:card,addedNodes:[x.media],removedNodes:[]}]);
  a.equal(card.querySelector('.bz-player-controls'),x.panel);
  a.equal(x.host.querySelectorAll('.bz-player-controls').length,2);
  a.equal(x.media.handlers.play.length,1);
 }
});

function boardWindowWithPlayer(x) {
 const board=fs.readFileSync(pages+'board-nodes.js','utf8');
 const marker=board.indexOf('// Esc inside the page goes to the page; anywhere else in the window it closes it.');
 a.ok(marker>=0,'board window Escape handler must be present');
 const start=board.lastIndexOf('root.addEventListener("keydown"',marker);
 const end=board.indexOf('\n    });',marker);
 a.ok(start>=0&&end>start,'read the actual board window keyboard handler');
 const register=vm.runInNewContext('(function(root,document,canvas,win,ctx,c,focusCard){'+board.slice(start,end)+'\n    });})');
 const root=x.doc.createElement('section');x.host.append(root);root.append(x.frame);
 const canvas=x.doc.createElement('canvas'), otherControl=x.doc.createElement('button');root.append(canvas,otherControl);
 const calls={closed:0,focused:0};
 register(root,x.doc,canvas,{close(){calls.closed++;}},{},{},()=>calls.focused++);
 return {root,otherControl,calls};
}
async function pressInTree(target,key){
 let stopped=false,defaultPrevented=false;
 const event={key,target,get defaultPrevented(){return defaultPrevented;},
  stopPropagation(){stopped=true;},preventDefault(){defaultPrevented=true;}};
 for(let node=target;node&&!stopped;node=node.parentElement)await node.emit('keydown',event);
 return {stopped,defaultPrevented};
}
test('Escape in a media button or seek slider closes the actual Idea Board node window and restores focus',async()=>{
 for(const control of ['play','seek']){
  const x=scene('audio',true),dialog=boardWindowWithPlayer(x);x.doc.activeElement=x[control];
  await pressInTree(x[control],'Escape');
  a.deepEqual(dialog.calls,{closed:1,focused:1});
 }
});
test('seek arrow and playback Space do not leak to the node, and Space keeps the button default',async()=>{
 const x=scene(),dialog=boardWindowWithPlayer(x);
 const keys=[];dialog.root.addEventListener('keydown',e=>keys.push(e.key));
 for(const [control,key] of [[x.seek,'ArrowLeft'],[x.play,' ']]){
  x.doc.activeElement=control;
  a.deepEqual(await pressInTree(control,key),{stopped:true,defaultPrevented:control===x.seek});
 }
 a.deepEqual(keys,[]);a.deepEqual(dialog.calls,{closed:0,focused:0});
 x.doc.activeElement=dialog.otherControl;await pressInTree(dialog.otherControl,'Escape');
 a.deepEqual(dialog.calls,{closed:1,focused:1});
});
test('Escape inside a full-screen player is reserved for the browser and only closes its node after exit',async()=>{
 const x=scene('video'),dialog=boardWindowWithPlayer(x);x.doc.activeElement=x.seek;
 await x.full.emit('click');
 a.equal(x.doc.fullscreenElement,x.frame);
 a.deepEqual(await pressInTree(x.seek,'Escape'),{stopped:true,defaultPrevented:false});
 a.deepEqual(dialog.calls,{closed:0,focused:0});
 await x.doc.exitFullscreen();await pressInTree(x.seek,'Escape');
 a.deepEqual(dialog.calls,{closed:1,focused:1});
});

test('buttons and bar take focus on a click in Safari too, so the card around them is not selected',()=>{
 const x=scene('video');for(const c of [x.play,x.mute,x.full,x.seek])a.equal(c.getAttribute('tabindex'),'0');
});
test('the arrow keys on the progress bar move five seconds and stay inside the track',async()=>{
 const x=scene();
 const press=async key=>{await x.seek.emit('keydown',{key,preventDefault(){},stopPropagation(){}});return x.media.currentTime;};
 a.equal(await press('ArrowRight'),5);a.equal(await press('ArrowUp'),10);a.equal(await press('ArrowDown'),5);
 a.equal(await press('ArrowLeft'),0);a.equal(await press('ArrowLeft'),0);
 x.media.currentTime=78;a.equal(await press('ArrowRight'),80);
});
test('a click on the video picture plays and pauses it, as the browser player did',async()=>{
 const x=scene('video');a.equal(x.media.tabIndex,-1);await x.media.emit('click');a.equal(x.media.paused,false);await x.media.emit('click');a.equal(x.media.paused,true);
 await x.media.emit('dblclick');a.equal(x.doc.fullscreenElement,x.frame);
});

test('a pause pressed while the file is still loading is not reported as a failure',async()=>{
 const x=scene(),status=x.panel.children.at(-1),refuse=name=>()=>Promise.reject(Object.assign(new Error(name),{name}));
 const press=async()=>{await x.play.emit('click');await new Promise(r=>setImmediate(r));return status.textContent;};
 x.media.play=refuse('AbortError');a.equal(await press(),'');
 x.media.play=refuse('NotSupportedError');a.equal(await press(),'Playback could not start.');
});
test('one press brings the sound back when the volume is at nothing, muted or not',async()=>{
 for(const muted of [true,false]){const x=scene();Object.assign(x.media,{muted,volume:0});await x.mute.emit('click');a.equal(x.media.muted,false);a.equal(x.media.volume,1);}
});
test('Space and the side arrows still work on a clicked video, and stay the board’s on an Idea Board card',async()=>{
 const x=scene('video');
 const press=async(key,extra={})=>{let taken=false;await x.media.emit('keydown',{key,...extra,preventDefault(){taken=true;}});return taken;};
 a.equal(await press(' '),true);a.equal(x.media.paused,false);await press(' ',{repeat:true});a.equal(x.media.paused,false);await press(' ');a.equal(x.media.paused,true);
 await press('ArrowRight');a.equal(x.media.currentTime,5);await press('ArrowLeft');a.equal(x.media.currentTime,0);
 a.equal(await press('ArrowRight',{ctrlKey:true}),false);
 x.frame.closest=s=>s==='.wb-card'?{}:null;
 a.equal(await press(' '),false);a.equal(x.media.paused,true);
});

// Same rule as scripts/test-one-style.mjs, repeated here because this file runs in test:ci.
test('no page brings the browser controls back',()=>{
 for(const f of fs.readdirSync(pages,{recursive:true})){
  if(!/\.(?:html|js|mjs)$/i.test(f))continue;
  a.doesNotMatch(fs.readFileSync(pages+f,'utf8'),/<(?:audio|video)\b[^>]*\scontrols(?:\s|=|\/?>)|\.controls\s*=\s*true\b|\.setAttribute\(\s*["']controls["']/i,f+': use the shared media player');
 }
});

test('a draggable card lets go while the player is being dragged, then takes it back',async()=>{
 const x=scene(),card={draggable:true};x.frame.closest=()=>card;
 await x.panel.emit('pointerdown',{stopPropagation(){}});a.equal(card.draggable,false);
 x.handlers.pointerup();a.equal(card.draggable,true);
});
