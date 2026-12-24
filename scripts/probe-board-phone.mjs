// Room 13880: the board on a phone. Three bugs a signed-in walk found at phone widths, and
// the checks that say they are fixed — the same three at 1280, so a desktop board is unchanged.
//
//   1. the selection bar, with 2-4 pictures picked: it is on screen and every button in it can
//      be tapped. Measured before: at 390 the board ends at x=373 and the bar spanned 375-1350.
//   2. the Browser skill window's X: it is not under the page's header (#bzChrome), and a tap
//      at its middle lands on the X. Measured before: X at y 75-115, under the header.
//   3. the Draw list at 360x740: everything fits the box without scrolling, no option under the
//      zoom controls, no label cut, no key label over the name. Measured before: 311px of
//      content in a 292px box, "Rectangle" cut to "Rectang", D over "Pen", the gear over the
//      bottom-right option.
//
// usage: node scripts/probe-board-phone.mjs [origin]      (SHOTS=<folder> keeps screenshots)
// Signed-in pages need a session: BZ_PROBE_COOKIE="name=value", or leave it unset against a local
// server and the probe signs a throwaway account in through the dev magic-link inbox (BZ_MAIL_LOG,
// default .data/outbound-mail.jsonl in the server's folder).
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.SHOTS || "";

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (!cond) failures++;
}
const shot = async (page, name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

async function devSignIn() {
  const email = `phone-${Date.now()}-${Math.floor(Math.random() * 1e6)}@local.test`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
    });
    if (res.ok) break;
    if (res.status !== 429) throw new Error(`magic-link request failed ${res.status}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  for (let i = 0; i < 60; i++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        let mail;
        try { mail = JSON.parse(line); } catch (_) { continue; }
        if ((mail.to || "").toLowerCase() !== email.toLowerCase()) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const verify = await fetch(link, { redirect: "manual" });
        const sc = verify.headers.get("set-cookie") || "";
        const m = sc.match(/([A-Za-z0-9_.-]+)=([^;]+)/);
        if (verify.status === 302 && m) return `${m[1]}=${m[2]}`;
        throw new Error(`verify answered ${verify.status}`);
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eqAt = cookie.indexOf("=");
const browser = await chromium.launch({ args: ["--no-sandbox"] });

// A board of three pictures, laid out so all three are in sight at every width.
const SIZES = [
  { label: "1280x800", width: 1280, height: 800 },
  { label: "390x844", width: 390, height: 844 },
  { label: "360x740", width: 360, height: 740 },
];

for (const size of SIZES) {
  console.log(`\n── ${size.label} ─────────────────────────────────────────`);
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height } });
  await context.addCookies([{
    name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
    domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
  }]);
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort());
  page.on("pageerror", (e) => { console.log("page error:", String(e).slice(0, 200)); failures++; });
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" })
    .catch(() => page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" }));
  await page.waitForSelector("#chatInput");
  await page.waitForTimeout(1200);
  await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
  await page.waitForTimeout(700);
  await shot(page, `${size.label}-01-board`);

  // ── the pictures ────────────────────────────────────────────────────────
  const urls = await page.evaluate(async () => {
    const out = [];
    const colours = ["#e8b923", "#2f80ed", "#27ae60"];
    for (let i = 0; i < colours.length; i++) {
      const cv = document.createElement("canvas");
      cv.width = 640; cv.height = 480;
      const g = cv.getContext("2d");
      g.fillStyle = colours[i]; g.fillRect(0, 0, 640, 480);
      g.fillStyle = "#111"; g.font = "bold 200px sans-serif"; g.fillText(String(i + 1), 250, 320);
      const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
      const res = await fetch("/api/buzzy/assets", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "image/png", "x-bz-path": `phone-probe-${i + 1}.png` }, body: blob,
      });
      const j = await res.json();
      out.push(j.url || j.path || j.asset);
    }
    return out;
  });
  await page.evaluate(async (list) => {
    const b = window.BeeZillaWhiteboard.current();
    b.clear();
    for (let i = 0; i < list.length; i++) {
      b.addCard({ kind: "image", title: "Phone probe " + (i + 1), url: list[i], contentType: "image/png" });
      for (let t = 0; t < 40; t++) {
        const n = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes("Phone probe " + (i + 1)));
        const img = n && n.querySelector("img.wb-img");
        if (img && img.complete && img.naturalWidth) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    b.fit();
  }, urls);
  await page.waitForTimeout(1200);
  // The pictures are sized when their bytes arrive: fit again after that, or three cards lay
  // out by their placeholder size and then grow over one another.
  await page.evaluate(() => window.BeeZillaWhiteboard.current().fit());
  await page.waitForTimeout(600);
  await page.locator(".wb-canvas").press("Escape");
  await page.waitForTimeout(150);

  // Pick the pictures the way a person does: the area tool round everything on the board, then
  // the bar's "Select … inside". Tapping each picture would fight the bar, which sits over the
  // pictures it is about (room 13880's own steps start from 2-4 pictures picked).
  // The marquee starts clear of the rail: on a desktop the rail is a column on the left, on a
  // phone it is a row across the top of the canvas — measuring it as a column there started the
  // drag at the canvas's right edge and marked nothing (a 4px-wide area, found in this probe).
  await page.locator(".wb-canvas").press("m");
  await page.waitForTimeout(250);
  const area = await page.evaluate(() => {
    const c = document.querySelector(".wb-canvas").getBoundingClientRect();
    const bar = document.querySelector(".wb-toolbar").getBoundingClientRect();
    const head = document.querySelector(".wb-head");
    const phone = window.matchMedia("(max-width: 760px)").matches;
    const top = Math.max(c.top, 0, head ? head.getBoundingClientRect().bottom : 0, phone ? bar.bottom : 0) + 4;
    const left = phone ? Math.max(c.left, 0) + 4 : Math.max(c.left, bar.right + 6);
    return { x1: Math.round(left), y1: Math.round(top), x2: Math.round(Math.min(c.right, innerWidth) - 6), y2: Math.round(Math.min(c.bottom, innerHeight) - 8) };
  });
  await page.mouse.move(area.x1, area.y1);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(area.x1 + ((area.x2 - area.x1) * i) / 12, area.y1 + ((area.y2 - area.y1) * i) / 12);
  await page.mouse.up();
  await page.waitForTimeout(500);
  await shot(page, `${size.label}-02-area-marked`);
  // The bar words the action by what the area holds on a wide board ("Select the 3 cards
  // inside") and says "Select what's inside" where the count does not fit, so match the verb.
  const selBtn = page.locator(".wb-areabar .wb-area-act", { hasText: /Select .*inside/ }).first();
  const haveSelBtn = (await selBtn.count()) > 0;
  if (haveSelBtn) { await selBtn.click(); await page.waitForTimeout(600); }
  check("the marked area offers to select the cards inside", haveSelBtn);
  await page.waitForTimeout(300);
  await shot(page, `${size.label}-02-pictures-selected`);

  const picked = await page.evaluate(() => document.querySelectorAll(".wb-card.wb-on").length);
  check("the three pictures are picked", picked >= 3, `picked ${picked}`);
  const bar = await page.evaluate(() => {
    const s = document.querySelector(".wb-selbar");
    if (!s || s.hidden) return null;
    const r = s.getBoundingClientRect();
    const btns = [...s.querySelectorAll("button")].filter((b) => b.offsetParent && !b.hidden).map((b) => {
      const br = b.getBoundingClientRect();
      const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
      return {
        text: (b.textContent || "").trim().slice(0, 40),
        x: Math.round(br.left), y: Math.round(br.top), w: Math.round(br.width), h: Math.round(br.height),
        tap: !!hit && (hit === b || b.contains(hit)),
      };
    });
    return {
      box: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)],
      onScreen: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
      merge: (s.textContent || "").includes("Merge 3 pictures into one"),
      btns,
      scrolls: s.scrollWidth > s.clientWidth + 1 || s.scrollHeight > s.clientHeight + 1,
    };
  });
  check("the selection bar is in sight", !!bar && bar.onScreen, JSON.stringify(bar && bar.box));
  check("it offers the merge of the three", !!bar && bar.merge);
  check("every button in it is whole and taps in place", !!bar && bar.btns.length > 0 && bar.btns.every((b) => b.tap && b.w > 0 && b.h > 0),
    bar ? bar.btns.map((b) => `${b.text || "(icon)"}@${b.x},${b.y} ${b.w}x${b.h} tap=${b.tap}`).join(" | ") : "no bar");
  check("nothing in it is cut off its own box", !!bar && !bar.scrolls, bar ? `scroll=${bar.scrolls}` : "");

  // ── the Browser skill window's X ────────────────────────────────────────
  await page.locator(".wb-canvas").press("Escape");
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const g = document.querySelector('.wb-tool[data-group="agent"]');
    if (g) g.click();
  });
  await page.waitForTimeout(250);
  const browserItem = page.locator('.wb-fly-item[data-tool="browser"]');
  if (await browserItem.count()) {
    await browserItem.first().click();
    await page.waitForTimeout(600);
    const spot = await page.evaluate(() => {
      const c = document.querySelector(".wb-canvas").getBoundingClientRect();
      for (let y = c.top + 60; y < Math.min(c.bottom, innerHeight) - 40; y += 30) {
        for (let x = c.left + 40; x < Math.min(c.right, innerWidth) - 40; x += 40) {
          const e = document.elementFromPoint(x, y);
          if (e && e.closest(".wb-canvas") && !e.closest(".wb-card, .wb-selbar, .wb-zoom, .wb-fly, .wb-toolbar, .wb-areabar")) return [Math.round(x), Math.round(y)];
        }
      }
      return null;
    });
    if (spot) { await page.mouse.click(spot[0], spot[1]); await page.waitForTimeout(900); }
    const win = await page.evaluate(() => {
      const w = document.querySelector(".wb-nwin-browser");
      if (!w) return null;
      const x = w.querySelector(".wb-nwin-x");
      if (!x) return null;
      const xr = x.getBoundingClientRect();
      const header = document.querySelector("header.bz-chrome-head") || document.querySelector("#bzChrome")?.closest("header") || document.getElementById("bzChrome");
      const hr = header ? header.getBoundingClientRect() : null;
      const hit = document.elementFromPoint(xr.left + xr.width / 2, xr.top + xr.height / 2);
      const meets = !!hr && xr.left < hr.right && hr.left < xr.right && xr.top < hr.bottom && hr.top < xr.bottom;
      return {
        x: [Math.round(xr.left), Math.round(xr.top), Math.round(xr.width), Math.round(xr.height)],
        header: hr ? [Math.round(hr.left), Math.round(hr.top), Math.round(hr.right), Math.round(hr.bottom)] : null,
        meets, tap: !!hit && (hit === x || x.contains(hit)),
      };
    });
    check("the Browser skill window opens", !!win, win ? JSON.stringify(win.x) : "no window");
    check("its X is not under the page header", !!win && !win.meets, win ? `X ${JSON.stringify(win.x)} header ${JSON.stringify(win.header)}` : "");
    check("a tap at the X lands on the X", !!win && win.tap);
    const least = size.width <= 640 ? 44 : 32;   // every button's size: for a finger, and for a pointer (buttons.css)
    check(`the X is a ${least}px target`, !!win && win.x[2] >= least && win.x[3] >= least, win ? `${win.x[2]}x${win.x[3]}` : "");
    await shot(page, `${size.label}-03-browser-x`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  } else {
    check("the Browser skill is in the Agent list", false, "no item");
  }

  // ── the Draw list ───────────────────────────────────────────────────────
  await page.locator(".wb-canvas").press("Escape");
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const g = document.querySelector('.wb-tool[data-group="draw"]');
    if (g) g.click();
  });
  await page.waitForTimeout(500);
  const fly = await page.evaluate(() => {
    const f = document.querySelector(".wb-fly");
    if (!f || f.hidden) return null;
    const fr = f.getBoundingClientRect();
    const zoom = document.querySelector(".wb-zoom");
    const zr = zoom && zoom.offsetParent ? zoom.getBoundingClientRect() : null;
    const items = [...f.querySelectorAll(".wb-fly-item")].filter((b) => b.offsetParent).map((b) => {
      const br = b.getBoundingClientRect();
      const strong = b.querySelector(".wb-fly-txt strong");
      const key = b.querySelector(".wb-fly-key");
      const kr = key && key.offsetParent ? key.getBoundingClientRect() : null;
      const sr = strong ? strong.getBoundingClientRect() : null;
      const inside = br.top >= fr.top - 0.5 && br.bottom <= fr.bottom + 0.5 && br.left >= fr.left - 0.5 && br.right <= fr.right + 0.5;
      const onScreen = br.top >= 0 && br.bottom <= innerHeight + 0.5 && br.left >= 0 && br.right <= innerWidth + 0.5;
      const cut = !!strong && strong.scrollWidth > strong.clientWidth + 1;
      const overlap = !!(sr && kr) && sr.right > kr.left + 0.5;
      const gear = !!(zr) && br.left < zr.right && zr.left < br.right && br.top < zr.bottom && zr.top < br.bottom;
      const tap = (() => { const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2); return !!hit && (hit === b || b.contains(hit)); })();
      return { name: (strong ? strong.textContent : "").trim(), inside, onScreen, cut, overlap, gear, tap, box: [Math.round(br.left), Math.round(br.top), Math.round(br.width), Math.round(br.height)] };
    });
    return {
      box: [Math.round(fr.left), Math.round(fr.top), Math.round(fr.width), Math.round(fr.height)],
      scrolls: f.scrollHeight > f.clientHeight + 1,
      content: f.scrollHeight, client: f.clientHeight,
      items,
    };
  });
  check("the Draw list opens", !!fly && fly.items.length === 8, fly ? `${fly.items.length} options` : "no list");
  check("every Draw option fits the box (no scrolling)", !!fly && !fly.scrolls, fly ? `${fly.content}px content in ${fly.client}px box` : "");
  check("every Draw option is inside the list", !!fly && fly.items.every((i) => i.inside && i.onScreen),
    fly ? fly.items.filter((i) => !i.inside || !i.onScreen).map((i) => `${i.name} ${i.box}`).join(" | ") : "");
  check("no Draw option is under the zoom controls", !!fly && fly.items.every((i) => !i.gear),
    fly ? fly.items.filter((i) => i.gear).map((i) => i.name).join(" | ") : "");
  check("no Draw name is cut", !!fly && fly.items.every((i) => !i.cut), fly ? fly.items.filter((i) => i.cut).map((i) => i.name).join(" | ") : "");
  check("no key label sits over a name", !!fly && fly.items.every((i) => !i.overlap), fly ? fly.items.filter((i) => i.overlap).map((i) => i.name).join(" | ") : "");
  check("every Draw option taps in place", !!fly && fly.items.every((i) => i.tap),
    fly ? fly.items.filter((i) => !i.tap).map((i) => `${i.name} ${i.box}`).join(" | ") : "");
  await shot(page, `${size.label}-04-draw-list`);
  await page.keyboard.press("Escape");

  await context.close();
}

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
