// Connects only to the user-provided external browser.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-panels-${Date.now().toString(36)}@test.local`;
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
const cookie = process.env.BZ_PROBE_COOKIE || await devSignIn();
const eq = cookie.indexOf("=");
const browser = await chromium.connectOverCDP(process.env.BZ_PROBE_CDP);
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{name: cookie.slice(0,eq), value: cookie.slice(eq+1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax"}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, r => r.abort());
let failures = 0;
function check(name, result, detail) { console.log(`${result ? "PASS" : "FAIL"} ${name}${!result && detail ? " " + JSON.stringify(detail) : ""}`); if (!result) failures++; }
try {
  await page.goto(`${ORIGIN}/buzzy/talk`, {waitUntil:"load"});
  await page.waitForSelector('#bzAgents .bzag-item[data-agent]', {timeout:20000});
  const monkey = page.locator('#bzAgents .bzag-item[data-agent]').filter({has: page.locator('.bzag-name', {hasText: /^Code Monkey$/})}).first();
  await monkey.click();
  await page.waitForSelector('#bzCodeMonkey.is-open');
  const top = await page.locator('#bzCodeMonkey').evaluate(p => p.getBoundingClientRect().top);
  check('desktop workshop starts at the top of the viewport', Math.abs(top) < 2);
  await page.locator('#bzCodeMonkey [data-cm-sessions]').click();
  await page.waitForSelector('#bzAgentPanel:not([hidden]) .bzap-name');
  check('Workshop Sessions opens Code Monkey history', /Code Monkey/.test(await page.locator('#bzAgentPanel .bzap-name').innerText()) && await page.locator('#bzCodeMonkey.is-open').count() === 0);
  await monkey.click();
  await page.waitForSelector('#bzCodeMonkey.is-open');
  const measure = () => page.evaluate(() => {
    const b=document.querySelector('#obBoard'), p=document.querySelector('#bzCodeMonkey');
    const r=b?.getBoundingClientRect(), q=p?.getBoundingClientRect();
    return {count:Number(!!document.querySelector('#bzCodeMonkey.is-open')) + Number(!!document.querySelector('#bzAgentPanel:not([hidden])')) + Number(!!document.querySelector('#bzHive')),
      boardVisible:!!b && !!r && r.width>0 && r.height>0 && getComputedStyle(b).display!=='none',
      boardRight:r?.right ?? null, workshopLeft:q?.left ?? null};
  });
  const immediate = await measure();
  // Selecting an agent opens the board asynchronously, while the departing agent
  // column and the new Workshop column can still be settling. Sample until the
  // visible board and panel geometry hold steady across consecutive frames.
  await page.waitForFunction(() => {
    const b=document.querySelector('#obBoard'), p=document.querySelector('#bzCodeMonkey');
    if (!b || !p || getComputedStyle(b).display==='none') { window.__bzPanelSample=null; return false; }
    const r=b.getBoundingClientRect(), q=p.getBoundingClientRect();
    if (r.width<=0 || r.height<=0 || q.width<=0) { window.__bzPanelSample=null; return false; }
    const old=window.__bzPanelSample;
    const stable=old && Math.abs(old.right-r.right)<0.25 && Math.abs(old.left-q.left)<0.25 ? old.stable+1 : 0;
    window.__bzPanelSample={right:r.right,left:q.left,stable};
    return stable>=5;
  }, null, {timeout:10000}).catch(() => {});
  const settled = await measure();
  console.log('Workshop board geometry (immediate, settled)', JSON.stringify({immediate,settled}));
  check('Code Monkey opens exactly one panel', settled.count === 1);
  check('Idea Board remains visible beside the workshop', settled.boardVisible && settled.boardRight <= settled.workshopLeft + 1);
  await page.locator('#bzAgents .bzag-item[data-hive]').first().click();
  await page.waitForSelector('#bzHive');
  check('Hive closes the workshop', await page.locator('#bzCodeMonkey.is-open').count() === 0);
  const created = await page.evaluate(async () => {
    const r = await fetch('/api/buzzy/sessions', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({fresh:true})});
    return r.ok;
  });
  check('created a conversation to test history', created);
  // Pressing BeeZilla while the Hive is open only changes who speaks (the Hive stays: probe-agent-hive
  // #365). Opening another agent's panel is what closes the Hive: press the bunny.
  await page.locator('#bzAgents .bzag-item[data-agent]', { has: page.locator('.bzag-name', { hasText: /bunny/i }) }).first().click();
  await page.waitForSelector('#bzAgentPanel:not([hidden])');
  check('agent panel closes Hive', await page.locator('#bzHive').count() === 0);
  // The conversation made above is BeeZilla's: with the Hive closed, BeeZilla's press opens her panel.
  await page.locator('#bzAgents .bzag-item[data-agent]').first().click();
  await page.waitForFunction(() => !/bunny/i.test(document.querySelector('#bzAgentPanel .bzap-name')?.textContent || 'bunny'), null, {timeout:15000});
  await page.waitForFunction(() => /History|No conversations/.test(document.querySelector('#bzAgentPanel')?.innerText || ''), null, {timeout:15000});
  await page.waitForSelector('#bzAgentPanel .bzap-chat', {timeout:15000});
  check('agent panel contains session rows and no folders heading', await page.evaluate(() => {const p = document.querySelector('#bzAgentPanel'); return !!p.querySelector('.bzap-chat') && ![...p.querySelectorAll('h2,h3')].some(h => /folders/i.test(h.textContent));}));
  const bunny = page.locator('#bzAgents .bzag-item[data-agent]').filter({has:page.locator('.bzag-name', {hasText:/^Bunnyzilla$/})}).first();
  const bunnyId = await bunny.getAttribute('data-agent');
  const bunnySession = await page.evaluate(async agentId => {
    const response = await fetch('/api/buzzy/sessions', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({agentId,fresh:true})});
    const json = await response.json(); return response.ok ? json.session?.id : null;
  }, bunnyId);
  await bunny.click();
  await page.waitForFunction(id => document.querySelector('#bzAgentPanel .bzap-chat[data-session="' + id + '"]'), bunnySession, {timeout:15000});
  check('pressing Bunnyzilla shows its own session', !!bunnySession && await page.locator('#bzAgentPanel .bzap-name').innerText() === 'Bunnyzilla');
  check('Bunnyzilla history does not contain BeeZilla’s session', await page.locator('#bzAgentPanel .bzap-chat').count() === 1);
  check('Talk has one send control', await page.locator('#chatSend').count() === 1 && await page.locator('#chatDoIt').count() === 0);
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Measure the same visible fixed handle as probe-drawer-tab.mjs.
  const railEdge = () => page.locator('#bzAgentsTab').evaluate(tab => tab.getBoundingClientRect().right);
  const bounds = async (selector, close, left) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return page.locator(selector).evaluate((p, args) => {
      // 'rail': the drawer handle's right edge measured NOW, with the sheet open (as probe-drawer-tab does).
      const tab=document.querySelector('#bzAgentsTab'), tr=tab && tab.getBoundingClientRect();
      const expected = args.left === 'rail' ? (tr && tr.width > 0 ? tr.right : 0) : args.left;
      const r=p.getBoundingClientRect(), x=p.querySelector(args.close), style=getComputedStyle(p);
      const xr=x?.getBoundingClientRect(), xs=x && getComputedStyle(x);
      const hit=document.elementFromPoint((expected + innerWidth)/2, innerHeight/2);
      const detail = {left:r.left, right:r.right, top:r.top, height:r.height, expectedLeft:expected,
        viewportWidth:innerWidth, viewportHeight:innerHeight, scrollWidth:document.documentElement.scrollWidth,
        closeVisible:!!x && !!xr && xr.width>0 && xr.height>0 && xs.display!=='none' && xs.visibility==='visible',
        visible:style.display!=='none' && style.visibility==='visible', onTop:!!hit && (p.contains(hit) || hit===p)};
      detail.ok = Math.abs(detail.left-expected)<2 && Math.abs(detail.top)<2 && Math.abs(detail.right-innerWidth)<2 && Math.abs(detail.height-innerHeight)<2 && detail.closeVisible && detail.visible && detail.onTop && detail.scrollWidth===innerWidth;
      return detail;
    }, {close, left});
  };
  await page.locator('#bzAgentPanel .bzap-x').click();
  for (const viewport of [{width:360,height:640}, {width:390,height:664}, {width:430,height:932}]) {
    await page.setViewportSize(viewport);
    // Load at the phone size, as a phone does (and as probe-drawer-tab.mjs does): shrinking a desktop
    // page in place leaves the drawer handle where the desktop rail put it.
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#bzAgentsTab', { state: 'visible', timeout: 20000 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const edge = await railEdge();
    check(`${viewport.width}: drawer rail has a real edge`, edge > 0 && edge < viewport.width);
    await page.evaluate(() => window.BeeZillaAgents.panel());
    const agent = await bounds('#bzAgentPanel', '.bzap-x', 0);
    check(`${viewport.width}: agent sheet covers the page and has its X`, agent.ok, agent);
    await page.locator('#bzAgentPanel .bzap-x').click();
    await page.evaluate(() => window.BeeZillaAgents.hive());
    const hive = await bounds('#bzHive', '.bzh-x', 'rail');
    check(`${viewport.width}: Hive clears rail and has its X`, hive.ok, hive);
    await page.locator('#bzHive .bzh-x').click();
    await page.evaluate(() => window.BeeZillaCodeMonkey.open());
    const workshop = await bounds('#bzCodeMonkey', '.bzcm-x', 'rail');
    check(`${viewport.width}: Workshop clears rail and has its X`, workshop.ok, workshop);
    if (viewport.width !== 430) await page.locator('#bzCodeMonkey .bzcm-x').click();
  }
  const actionPadding = await page.locator('#bzCodeMonkey .bzcm-all').evaluateAll(buttons => buttons.map(button => {
    const s = getComputedStyle(button), font = parseFloat(s.fontSize);
    return { label: button.textContent.trim(), left: parseFloat(s.paddingLeft), right: parseFloat(s.paddingRight), minimum: font * 1.3 };
  }));
  check('Workshop action labels clear both hexagon tips', actionPadding.length === 2 && actionPadding.every(x => x.left + 0.5 >= x.minimum && x.right + 0.5 >= x.minimum));
  if (SHOTS) await page.screenshot({path:`${SHOTS}/side-panels-phone.png`});
} finally { await context.close(); await browser.close(); }
if (failures) process.exitCode = 1;
