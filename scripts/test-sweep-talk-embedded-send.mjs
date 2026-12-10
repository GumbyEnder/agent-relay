import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source = readFileSync(process.env.TALK_TEST_SOURCE || 'public/buzzy/chat.js', 'utf8');
class Element {
  constructor(tag) { this.tagName=tag; this.children=[]; this.listeners={}; this.style={}; this.value=''; }
  appendChild(el) { this.children.push(el); el.parentNode=this; return el; }
  addEventListener(name, fn) { this.listeners[name]=fn; }
  querySelectorAll() { return []; }
}
const host=new Element('host'), head=new Element('head');
let resolveRequest, calls=0;
const context={ document:{head,createElement:tag=>new Element(tag),getElementById:()=>null}, window:{}, localStorage:{getItem:()=>null,setItem(){}}, performance:{now:()=>0}, fetch:()=>{calls++;return new Promise(r=>{resolveRequest=r;});}, TextDecoder };
vm.createContext(context); vm.runInContext(source,context);
context.window.BeeZillaChat.mount(host,{});
const row=host.children[0].children[3], input=row.children[0], button=row.children[1];
input.value='first'; button.listeners.click();
input.value='second'; input.listeners.keydown({key:'Enter'});
assert.equal(calls,1); assert.equal(input.value,'second');
resolveRequest({ok:true,headers:{get:()=> 'application/json'},json:async()=>({reply:'done'})});
await new Promise(resolve=>setImmediate(resolve));
assert.equal(button.disabled,false);
input.listeners.keydown({key:'Enter'}); assert.equal(calls,2);
console.log('PASS embedded-send');
