const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const js=fs.readFileSync(require('node:path').join(__dirname,'../public/buzzy/player.js'),'utf8');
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
 const win={addEventListener:(ev,cb)=>handlers[ev]=cb,BeeZillaWave:{decorate:()=>new E('canvas')}};
 const media=new E(kind);media.setAttribute('data-bz-player','');if(wave)media.setAttribute('data-bz-wave','');
 Object.assign(media,{id:'same',duration:80,currentTime:0,volume:1,paused:true,muted:false,play:async()=>{media.paused=false;await media.emit('play');},pause:async()=>{media.paused=true;await media.emit('pause');}});
 host.append(media);
 class MutationObserver{constructor(fn){observe=fn;}observe(){}}
 vm.runInNewContext(js,{window:win,document:doc,MutationObserver});
 const frame=host.children[0], panel=frame.children[1], play=panel.children[0],seek=panel.children[1].children.at(-1),mute=panel.children[3],volume=panel.children[4].children[0];
 return {host,doc,win,media,frame,panel,seek,play,mute,volume,observe};
}
test('mount retains original audio/id and adds a single waveform once',()=>{const x=scene('audio',true);a.equal(x.frame.children[0],x.media);a.equal(x.media.id,'same');a.equal(x.host.querySelectorAll('canvas').length,1);a.equal(x.win.BeeZillaPlayer.mount(x.media).play,x.play);a.equal(x.host.querySelectorAll('canvas').length,1);});
test('play and pause update the same audio state and the button label',async()=>{const x=scene();a.equal(x.play.getAttribute('aria-label'),'Play');await x.play.emit('click');a.equal(x.play.getAttribute('aria-label'),'Pause');await x.play.emit('click');a.equal(x.play.getAttribute('aria-label'),'Play');});
test('the named native range changes media position and updates accessible elapsed time',async()=>{const x=scene();a.equal(x.seek.type,'range');a.equal(x.seek.getAttribute('aria-label'),'Playback position');x.seek.value='50';await x.seek.emit('input');a.equal(x.media.currentTime,40);await x.media.emit('seeked');a.equal(x.seek.getAttribute('aria-valuetext'),'0:40 of 1:20');});
test('volume and mute operate on media without replacing it',async()=>{const x=scene();x.volume.value='35';await x.volume.emit('input');a.equal(x.media.volume,.35);await x.mute.emit('click');await x.media.emit('volumechange');a.equal(x.media.muted,true);a.equal(x.mute.getAttribute('aria-label'),'Unmute');});
test('slider events stop before a card receives them and drag start is cancelled inside controls',async()=>{const x=scene();let stops=0,prevent=0;await x.panel.emit('pointerdown',{stopPropagation(){stops++;}});await x.panel.emit('dragstart',{stopPropagation(){stops++;},preventDefault(){prevent++;}});a.equal(stops,2);a.equal(prevent,1);});
test('fullscreen wraps video and its custom controls, then exits',async()=>{const x=scene('video');a.equal(x.media.playsInline,true);const b=x.panel.children[5];a.equal(b.getAttribute('aria-label'),'Full screen');await b.emit('click');a.equal(x.doc.fullscreenElement,x.frame);a.equal(b.getAttribute('aria-label'),'Exit full screen');await b.emit('click');a.equal(x.doc.fullscreenElement,null);});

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
