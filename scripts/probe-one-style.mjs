// Connect only to the user-provided external browser.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-one-style-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}


if (!process.env.BZ_PROBE_CDP) throw new Error("Set BZ_PROBE_CDP to your external browser's DevTools endpoint");
if (!SHOTS) throw new Error('Set BZ_PROBE_SHOTS to a directory for screenshots');
const cookie = process.env.BZ_PROBE_COOKIE || await devSignIn();
const eq = cookie.indexOf('=');
const browser = await chromium.connectOverCDP(process.env.BZ_PROBE_CDP);
const context = await browser.newContext({viewport:{width:1440,height:900}});
await context.addCookies([{name:cookie.slice(0,eq),value:cookie.slice(eq+1),domain:new URL(ORIGIN).hostname,path:'/',httpOnly:true,secure:ORIGIN.startsWith('https:'),sameSite:'Lax'}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, r => r.abort());
let fails=0;
function check(label,ok,details) { console.log(`${ok?'PASS':'FAIL'} ${label}${details===undefined?'':' '+JSON.stringify(details)}`); if(!ok) fails++; }
async function inspect(label) {
  const data=await page.evaluate(() => {
    const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden' && r.bottom>0 && r.top<innerHeight && r.right>0 && r.left<innerWidth;};
    // A phone's agents rail is a straight strip at the edge of the screen, not a boxed button (shapes.css).
    const buttons=[...document.querySelectorAll('button:not(#bzAgentsTab)')].filter(visible);
    // Tabs are text with an underline, not outlined or filled controls.
    const boxed=buttons.filter(b=>{const s=getComputedStyle(b); const alpha=s.backgroundColor.match(/rgba?\(([^)]+)\)/); const v=alpha ? alpha[1].split(',') : []; const opaque=v.length===3 || (v.length>3 && Number(v[3])>0); const border=['Top','Right','Bottom','Left'].some(side=>parseFloat(s['border'+side+'Width'])>0 && s['border'+side+'Style']!=='none' && s['border'+side+'Color']!=='rgba(0, 0, 0, 0)'); return opaque || s.backgroundImage!=='none' || border;});
    const bad=boxed.filter(b=>{const s=getComputedStyle(b);return s.clipPath==='none' || parseFloat(s.borderTopLeftRadius)>2 || parseFloat(s.borderTopRightRadius)>2 || parseFloat(s.borderBottomLeftRadius)>2 || parseFloat(s.borderBottomRightRadius)>2;}).map(b=>({label:b.getAttribute('aria-label')||b.innerText.slice(0,50),id:b.id,cls:b.className}));
    const yellow=[...document.querySelectorAll('body *')].filter(e=>visible(e) && !e.closest('.privacy-btn,.privacy-pop,.privacy-popover,[data-mode],.privacy-panel,.ctx-meter.warn,.ws-busy,.wb-k-approval,.wb-r-agent')).filter(e=>{const s=getComputedStyle(e);return [s.color,s.backgroundColor,s.borderTopColor,s.borderRightColor,s.borderBottomColor,s.borderLeftColor,s.boxShadow,s.fill,s.stroke].some(v=>/rgba?\(\s*255\s*,\s*(193\s*,\s*7|212\s*,\s*13|213\s*,\s*79|179\s*,\s*0)(?:\s*[,/]\s*[^)]*)?\s*\)/i.test(v));}).slice(0,20).map(e=>{const s=getComputedStyle(e);return {tag:e.tagName,id:e.id,cls:String(e.className).slice(0,90),color:s.color,background:s.backgroundColor,border:s.borderTopColor,shadow:s.boxShadow,fill:s.fill,stroke:s.stroke};});
    const outlined=[...document.querySelectorAll('.bz-share-btn,.ob-see-board,.privacy-btn,.bzcm-all,.bzb-btn:not(.primary),.wb-btn:not(.wb-primary),button.secondary')].filter(visible);
    const noLayer=outlined.filter(e=>{const line=getComputedStyle(e,'::after');return line.content==='none' || line.clipPath==='none' || line.position!=='absolute';}).map(e=>({id:e.id,cls:e.className}));
    const grips=[...document.querySelectorAll('.bz-rs-e,.bz-rs-w,.bz-rs-n,.bz-rs-s')].filter(visible).filter(e=>{const r=e.getBoundingClientRect();return (e.matches('.bz-rs-e,.bz-rs-w') ? r.width : r.height)>7;}).map(e=>e.className);
    const mic=document.querySelector('#micBtn .tb-label');
    return {buttons:boxed.length,bad,yellow,noLayer,grips,mic:mic?.textContent,scheme:getComputedStyle(document.documentElement).colorScheme,agent:document.documentElement.getAttribute('data-bz-agent')};
  });
  check(`${label}: visible buttons use a polygon and no rounded corners`,data.buttons>0 && data.bad.length===0,data.bad);
  check(`${label}: Code Monkey is active and no yellow UI remains`,!!data.agent && data.yellow.length===0,data.yellow);
  check(`${label}: outlined controls have a line that follows their points`,data.noLayer.length===0,data.noLayer);
  check(`${label}: idle Talk names Code Monkey`, !/^Talk to /.test(data.mic || '') || data.mic==='Talk to Code Monkey', data.mic);
  check(`${label}: resize edge grips stay 6px`, data.grips.length===0, data.grips);
  check(`${label}: root uses dark colour scheme`,/dark/.test(data.scheme),data.scheme);
  await page.screenshot({path:`${SHOTS}/${label.replace(/[^a-z0-9-]+/gi,'-')}.png`});
}
async function inspectPhoneHeader(path) {
  await page.waitForSelector('#bzHead #micBtn', { state: 'visible', timeout: 15000 });
  await page.waitForSelector('#bzHead #privacyBtn', { state: 'visible', timeout: 15000 });
  const state = await page.evaluate(() => {
    const mic = document.querySelector('#bzHead #micBtn');
    const field = document.querySelector('#bzHead .talk-field');
    const privacy = document.querySelector('#bzHead #privacyBtn');
    const account = document.querySelector('#bzChrome .bz-account');
    const feedback = document.querySelector('#bzChrome .bz-ask');
    if (!mic || !field || !privacy || !account || !feedback) return { missing: true };
    const original = account.textContent;
    // Exercise truncation even when the disposable probe account has a short name.
    account.textContent = 'a.very.long.email.address.for.testing.header.overflow@example.test';
    const m = mic.getBoundingClientRect(), f = field.getBoundingClientRect();
    const p = privacy.getBoundingClientRect(), a = account.getBoundingClientRect(), b = feedback.getBoundingClientRect();
    const accountStyle = getComputedStyle(account), label = mic.querySelector('.tb-label');
    const result = {
      micWidth: m.width, fieldWidth: f.width,
      labelHidden: !!label && getComputedStyle(label).display === 'none',
      micClip: getComputedStyle(mic).clipPath,
      privacy: {left:p.left, right:p.right, top:p.top, bottom:p.bottom, viewportWidth:innerWidth, viewportHeight:innerHeight},
      account: {right:a.right, feedbackLeft:b.left, clipped:account.scrollWidth > account.clientWidth, overflow:accountStyle.overflow, textOverflow:accountStyle.textOverflow}
    };
    account.textContent = original;
    return result;
  });
  check(`${path}-390: Talk is icon-only and at most 64px`, !state.missing && state.micWidth <= 64 && state.labelHidden && /polygon\(50% 0%/.test(state.micClip || ''), state);
  check(`${path}-390: text field is at least 140px`, !state.missing && state.fieldWidth >= 140, state.fieldWidth);
  const p = state.privacy;
  check(`${path}-390: privacy is fully inside the viewport`, !!p && p.left >= 0 && p.right <= p.viewportWidth && p.top >= 0 && p.bottom <= p.viewportHeight, p);
  const a = state.account;
  check(`${path}-390: long account ends before Feedback with an ellipsis`, !!a && a.right <= a.feedbackLeft + 0.5 && a.clipped && a.overflow === 'hidden' && a.textOverflow === 'ellipsis', a);
}

try {
 for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
  await page.setViewportSize(viewport);
  await page.goto(`${ORIGIN}/buzzy/talk`,{waitUntil:'load'});
  await page.waitForSelector('#bzAgents .bzag-item[data-agent]',{state:'attached',timeout:20000});
  await page.evaluate(() => {const a=window.BeeZillaAgents.list().find(x=>x.creature==='monkey'); if(a) window.BeeZillaAgents.open(a.id);});
  await page.waitForFunction(()=>!!document.documentElement.getAttribute('data-bz-agent'),null,{timeout:15000});
  await page.waitForTimeout(600); // let the colour fade that paint() starts finish
  await inspect(`talk-${viewport.width}`);
  await page.evaluate(()=>window.bzBrowseSelect && window.bzBrowseSelect('inspiration'));
  await inspect(`inspiration-${viewport.width}`);
  await page.evaluate(()=>document.getElementById('boardToggle')?.click());
  await inspect(`board-${viewport.width}`);
  for (const path of ['memory','library']) {
    await page.goto(`${ORIGIN}/buzzy/${path}`,{waitUntil:'load'});
    await page.waitForSelector('#bzAgents .bzag-item[data-agent]',{state:'attached',timeout:20000});
    await page.waitForSelector('#bzHead #micBtn', {state:'visible',timeout:15000});
    await page.evaluate(()=>{const a=window.BeeZillaAgents.list().find(x=>x.creature==='monkey');if(a) window.BeeZillaAgents.paint(a);});
    // Let the colour transitions that paint() starts finish before reading colours (a control is
    // still mid-fade from yellow for ~0.2 s, which is not yellow left behind).
    await page.waitForTimeout(600);
    await inspect(`${path}-${viewport.width}`);
    if (viewport.width === 390) await inspectPhoneHeader(path);
    else check(`${path}-${viewport.width}: Talk label is visible`, await page.locator('#bzHead #micBtn .tb-label').isVisible());
  }
 }
} finally { await context.close(); await browser.close(); }
if(fails) process.exitCode=1;
