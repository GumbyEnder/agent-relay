// node --test scripts/test-desktop-talk-history.mjs
// Run Talk's actual history controls against a tiny DOM and deferred local GETs.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a !== -1 && b > a, start);
  return html.slice(a,b);
}
const code = [
  section("    function activeCompanyId()", "    function esc(s)"),
  section("    function showChatScreen()", "    // The brief is one inline strip"),
  section("    function goBackToRecent()", "    var rwShowAll ="),
  section("    // ── Sessions drawer", "    // Show chat screen on load"),
].join("\n");

function setup() {
  const nodes = new Map(), transcript = [], shown = [];
  const chats = ["first", "last"].map(id => ({id, title:id, companyId:"ours"}));
  function el() {
    const classes = new Set(), children = new Map();
    return {
      classList: { add:c=>classes.add(c), remove:c=>classes.delete(c), contains:c=>classes.has(c) },
      setAttribute(k,v){this[k]=v;}, closest(){return null;}, focus(){}, addEventListener(name,fn){this["on"+name]=fn;},
      cards:[], set innerHTML(text){this.markup=text;this.cards=[];},
      appendChild(c){ this.cards.push(c); },
      querySelector(key){ if(!children.has(key))children.set(key,el()); return children.get(key); },
    };
  }
  const get = id => { if(!nodes.has(id)) nodes.set(id,el()); return nodes.get(id); };
  let company = "ours";
  const companies = {ready:()=>true,activeId:()=>company,onChange(){}};
  const context = {
    window: {location:{pathname:"/buzzy/talk"}, BZCompanies:companies}, BZCompanies:companies,
    document:{getElementById:get,createElement:el}, setTimeout(fn){fn();}, AbortSignal,
    chatState:{sessionId:"current",messages:[{role:"assistant",content:"current"}],boundCompanyId:company,slots:{}},
    SESSIONS_BASE:"/api/buzzy/sessions",
    fetch(url,opts){
      assert.equal(opts.method ?? "GET","GET");
      assert.equal(opts.credentials,"same-origin");
      if (url.startsWith("/api/buzzy/sessions")) return Promise.resolve({ok:true,json:async()=>({sessions:chats})});
      assert.match(url,/^\/api\/buzzy\/transcript\?(sessionId|jobId)=/);
      return new Promise((resolve,reject)=>transcript.push({url,resolve,reject}));
    },
    setBackVisible(){},resetDraftGate(){},setChatMascot(){},renderSlotChecklist(){},updateChrome(){},
    showRecentWork(){},resetContextMeter(){},loadCompanyPaper(){},
    renderChatMessages(){ shown.push(context.chatState.messages[0]?.content); },
  };
  runInNewContext(code,context);
  async function drawer(){
    get("sessionsToggle").onclick();
    await settle();
    const cards=get("sessionsList").cards;
    assert.equal(cards.length,2);
    return i=>cards[i].querySelector(".sc-open").onclick();
  }
  function resolve(i, label, status=200) {
    transcript[i].resolve({status,ok:status===200,json:async()=>({
      messages:[{role:"assistant",content:label},{role:"user",content:"reply"}],slots:{title:label},
    })});
  }
  return {context, get, shown, transcript, drawer, resolve,
    switchCompany(){company="other";context.applyChatCompany({id:company,name:"Other"});},
  };
}

test("History: a slow first selection cannot overwrite the last choice, decisions or active chat", async()=>{
  const ui=setup(), open=await ui.drawer();
  open(0);open(1);
  assert.deepEqual(ui.transcript.map(r=>r.url),["/api/buzzy/transcript?sessionId=first","/api/buzzy/transcript?sessionId=last"]);
  ui.resolve(1,"last");await settle();
  ui.resolve(0,"first");await settle();
  assert.equal(ui.context.chatState.sessionId,"last");
  assert.equal(ui.context.chatState.slots.title,"last");
  assert.deepEqual(ui.shown,["last"]);
});

test("a superseded request cannot paint even while the chosen response is still decoding", async()=>{
  const ui=setup(), open=await ui.drawer();
  open(0);
  let finish;
  ui.transcript[0].resolve({status:200,ok:true,json:()=>new Promise(resolve=>{finish=resolve;})});
  await settle();
  open(1);
  finish({messages:[{role:"assistant",content:"old"}]});
  await settle();
  assert.equal(ui.context.chatState.sessionId,"current");
  assert.deepEqual(ui.shown,[]);
  ui.resolve(1,"last");await settle();
  assert.deepEqual(ui.shown,["last"]);
});

test("a stale failure does not replace the newer history; current errors still display", async()=>{
  for(const fail of ["http","offline"]){
    const ui=setup(),open=await ui.drawer();
    open(0);open(1);
    if(fail==="http") ui.resolve(0,"",500);
    else ui.transcript[0].reject(new Error("offline"));
    await settle();
    assert.equal(ui.get("sessionsList").cards.length,2);
    ui.resolve(1,"",500);await settle();
    assert.match(ui.get("sessionsList").markup,/Couldn't open/);
  }
});

test("leaving History, starting a blank chat or switching company cancels a pending choice", async()=>{
  for(const leave of [
    ui=>ui.get("sessionsClose").onclick(),
    ui=>ui.get("sessionsOverlay").onclick(),
    ui=>ui.context.newChatNow(),
    ui=>ui.get("backToRecent").onclick(),
    ui=>ui.switchCompany(),
  ]){
    const ui=setup(),open=await ui.drawer();open(0);leave(ui);
    const before=JSON.stringify(ui.context.chatState);
    ui.resolve(0,"stale");await settle();
    assert.equal(JSON.stringify(ui.context.chatState),before);
  }
});

test("a late startup transcript or fallback must not replace explicitly opened history",async()=>{
  for(const status of [200,500]){
    const ui=setup();
    ui.context.chatState.messages=[];
    ui.context.chatState.jobId="startup";
    const pending=ui.context.restoreTranscript();
    const open=await ui.drawer();open(1);
    ui.resolve(1,"last");await settle();
    ui.resolve(0,"startup",status);await pending;
    assert.deepEqual(ui.shown,["last"]);
    assert.equal(ui.context.chatState.messages.length,2);
  }
});

test("ordinary startup restore still runs after just viewing and closing History",async()=>{
  const ui=setup();
  ui.context.chatState.messages=[];
  ui.context.chatState.jobId="startup";
  const pending=ui.context.restoreTranscript();
  await ui.drawer();ui.get("sessionsClose").onclick();
  ui.resolve(0,"startup");await pending;
  assert.deepEqual(ui.shown,["startup"]);
});

test("a new message protects the conversation, and a current signed-out reply keeps the existing redirect",async()=>{
  const ui=setup(), open=await ui.drawer();
  open(0);ui.context.chatState.messages.push({role:"user",content:"new question"});
  ui.resolve(0,"stale");await settle();
  assert.equal(ui.context.chatState.sessionId,"current");
  assert.equal(ui.context.chatState.messages.at(-1).content,"new question");
  open(1);ui.resolve(1,"",401);await settle();
  assert.equal(ui.context.window.location.href,"/buzzy/landing");
});
