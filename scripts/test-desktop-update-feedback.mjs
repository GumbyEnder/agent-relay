import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const main = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
const settings = readFileSync(new URL("../public/buzzy/settings.html", import.meta.url), "utf8");
// The ported page loads its one display module as an external script before
// the inline updater UI, so the harness must load the real module too or
// window.BeeZillaUpdateLine is undefined. Importing the shipped file keeps the
// test honest: the strings asserted below come from the same pure function the
// app renders with.
await import(new URL("../public/buzzy/update-line.js", import.meta.url).href);
const BeeZillaUpdateLine = globalThis.BeeZillaUpdateLine;

async function regression(main, settings, assert) {
  main = main.replace(/\r\n/g, "\n");
  settings = settings.replace(/\r\n/g, "\n");
  const data = main.slice(main.indexOf("function checkDesktopUpdates()"), main.indexOf("\napp.whenReady()"));
  const start=settings.indexOf("(function initUpdates()");
  const ui=settings.slice(start,settings.indexOf('\n\n        $("open-logs")',start)).trim();
  assert.ok(data.includes("async function runDesktopUpdateCheck()"));
  assert.ok(ui.endsWith("})();"));
  const make=new Function("installUpdater","logLine","setTimeout","clearTimeout",`let updaterRef=null,updateCheckPromise=null,updateState={checkedAt:100,error:"old error",available:"0.3.8",downloaded:null,downloading:null};${data};return {check:checkDesktopUpdates,state:()=>updateState};`);
  let fire, resolveLate, mode="reject";
  const fake={checkForUpdates:()=>{
    if(mode==="reject") return Promise.reject(new Error("fake private details"));
    if(mode==="timeout") return new Promise(r=>{resolveLate=r});
    return Promise.resolve(mode==="none"?{isUpdateAvailable:false}:{isUpdateAvailable:true,updateInfo:{version:"0.3.8"}});
  }};
  const runner=make(async()=>fake,()=>{},f=>{fire=f;return 1},()=>{});
  const a=runner.check();
  assert.equal(runner.check(),a,"startup and manual check deduplicate");
  await a;
  assert.deepEqual(runner.state(),{checkedAt:null,error:"Could not check for updates. Try again.",available:null,downloaded:null,downloading:null,checking:false});
  mode="none"; await runner.check();
  assert.ok(runner.state().checkedAt>100&&!runner.state().error&&!runner.state().available,"success clears prior failure");
  mode="available"; await runner.check();
  assert.equal(runner.state().available,"0.3.8");
  mode="timeout";const b=runner.check();fire();await b;resolveLate({isUpdateAvailable:false});await Promise.resolve();
  assert.ok(runner.state().error&&!runner.state().checkedAt,"late success does not overwrite timeout");
  const disabled=make(async()=>null,()=>{},()=>1,()=>{});await disabled.check();
  assert.equal(disabled.state().error,"Updates are unavailable in this build.");
  assert.equal(disabled.state().checking,false);
  const nodes=new Map();
  const $=id=>nodes.get(id)||nodes.set(id,{hidden:false,disabled:false,textContent:"",events:{},addEventListener(k,f){this.events[k]=f}}).get(id);
  const response=data=>({ok:true,data});
  let result=response({version:"0.3.7",checkedAt:10,error:"Could not check for updates. Try again."}),resolveStatus;
  const status=new Promise(r=>{resolveStatus=r});
  const stub={beezilla:{updates:{status:()=>status,check:async()=>result,download:async()=>({ok:false}),install:async()=>response({ok:false})}},BeeZillaUpdateLine};
  new Function("window","$","say",ui)(stub,$,(e,t)=>{e.textContent=t});
  await $("update-check").events.click();
  assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - update check unavailable");
  assert.match($("update-status").textContent,/Could not check/);
  resolveStatus(response({version:"9.9.9",checkedAt:1,error:null}));await status;
  assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - update check unavailable","initial status is not allowed to overwrite a manual result");
  result=response({version:"0.3.7",checkedAt:11,error:null,downloading:42});
  await $("update-check").events.click();assert.equal($("update-status").textContent,"Downloading 42%…");
  result=response({version:"0.3.7",checkedAt:12,error:null,downloading:null,available:null});
  await $("update-check").events.click();assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - up to date");
  await $("update-download").events.click();assert.match($("update-status").textContent,/Could not download/);
  assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - update check unavailable");
  await $("update-install").events.click();assert.match($("update-status").textContent,/Could not restart/);assert.equal($("update-install").disabled,false);
  let finishCheck;
  stub.beezilla.updates.check=()=>new Promise(r=>{finishCheck=r});
  const checking=$("update-check").events.click();
  assert.equal($("update-status").textContent,"Checking for updates…");
  assert.equal($("update-check").disabled,true);
  finishCheck(response({version:"0.3.7",available:"0.3.8",checkedAt:13,error:null}));
  await checking;
  assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - update available: 0.3.8");
  assert.equal($("update-download").hidden,false);
  await $("update-download").events.click();
  assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - update check unavailable","a failed download is reported on the version line");
  assert.equal($("update-download").hidden,true,"the download button is hidden while the error stands");
  stub.beezilla.updates.check=async()=>response({version:"0.3.7",available:null,downloaded:"0.3.8",error:"Could not check for updates.",checkedAt:null});
  await $("update-check").events.click();
  assert.equal($("update-version").textContent,"BeeZilla 0.3.7 - 0.3.8 ready to install");
  assert.equal($("update-install").hidden,false,"a downloaded update remains available after a feed error");
  const freshNodes=new Map();
  const fresh=id=>freshNodes.get(id)||freshNodes.set(id,{hidden:false,textContent:"",addEventListener(){}}).get(id);
  const freshUpdates={status:async()=>response({version:"0.3.7",available:null,checkedAt:null,error:null})};
  new Function("window","$","say",ui)({beezilla:{updates:freshUpdates},BeeZillaUpdateLine},fresh,(e,t)=>{e.textContent=t});
  await Promise.resolve();
  assert.equal(fresh("update-version").textContent,"BeeZilla 0.3.7 - update check unavailable");
  assert.match(settings,/id="update-status" role="status" aria-live="polite"/);
  assert.match(main,/updater\.autoInstallOnAppQuit = false;/);
  assert.match(main,/!updaterRef \|\| !updateState\.downloaded/);
}

await regression(main, settings, assert);
console.log("BeeZilla update check and renderer regressions passed");
