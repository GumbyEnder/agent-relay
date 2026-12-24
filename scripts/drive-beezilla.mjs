// Drive BeeZilla's real Talk page like a person, one command at a time (for agents and tests).
//
// A ChatGPT (Codex) helper wrote this on 2026-11-30 and used it to have BeeZilla animate the
// owner's 25 face expressions into GIFs (docs/beezilla/ANIMATE.md). It needs a local production
// build (docs/beezilla/LOCAL-TESTING.md) and a windowless Chromium with a DevTools port; one tab
// in that browser's default context persists between calls, so each call picks up where the
// last one left off.
//
//   BZ_ORIGIN=http://127.0.0.1:3171   BZ_CDP=http://127.0.0.1:9431
//   BZ_MAIL_LOG=<server folder>/.data/outbound-mail.jsonl   BZ_DRIVE_OUT=<folder for results>
//
//   node scripts/drive-beezilla.mjs start                sign in as a new throwaway account, open Talk and the Idea Board
//   node scripts/drive-beezilla.mjs upload <file…>       put pictures on the board with its own Upload tool (12 at a time)
//   node scripts/drive-beezilla.mjs point <title words>  rest the mouse on that card ("this")
//   node scripts/drive-beezilla.mjs say "<message>"      send it, wait for the reply, keep the reply, its files and turn data
//   node scripts/drive-beezilla.mjs board                list the board's cards
//   node scripts/drive-beezilla.mjs shot <file.png>      a screenshot of the tab
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const origin = (process.env.BZ_ORIGIN || "http://127.0.0.1:3171").replace(/\/$/, "");
const cdp = process.env.BZ_CDP || "http://127.0.0.1:9431";
const mail = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const out = path.resolve(process.env.BZ_DRIVE_OUT || "/tmp/beezilla-drive");
const [cmd, ...args] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function gifFrames(b) {
  if (b.length < 13 || !["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString("ascii")))
    return null;
  let p = 13,
    frames = 0;
  if (b[10] & 128) p += 3 * 2 ** ((b[10] & 7) + 1);
  function blocks() {
    while (true) {
      if (p >= b.length) throw Error("truncated GIF sub-block");
      const n = b[p++];
      if (!n) return;
      p += n;
      if (p > b.length) throw Error("truncated GIF data");
    }
  }
  while (p < b.length) {
    const tag = b[p++];
    if (tag === 0x3b) return frames;
    if (tag === 0x21) {
      if (p >= b.length) throw Error("truncated GIF extension");
      p++;
      blocks();
    } else if (tag === 0x2c) {
      if (p + 9 > b.length) throw Error("truncated GIF image");
      const packed = b[p + 8];
      p += 9;
      if (packed & 128) p += 3 * 2 ** ((packed & 7) + 1);
      if (p >= b.length) throw Error("truncated GIF image data");
      p++;
      blocks();
      frames++;
    } else throw Error("invalid GIF block");
  }
  throw Error("GIF missing trailer");
}
async function signIn() {
  const email = `drive-${Date.now()}@test.local`;
  const r = await fetch(origin + "/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!r.ok) throw Error(`magic link request: HTTP ${r.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(mail))
      for (const line of readFileSync(mail, "utf8").split("\n").reverse()) {
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.to !== email) continue;
        const link =
          m.actionUrl || (m.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, origin), {
          redirect: "manual",
        });
        const cookie = (v.headers.getSetCookie?.() || [])
          .map((c) => c.split(";")[0])
          .find((c) => c.includes("session_token"));
        if (cookie) return { email, cookie };
      }
    await sleep(500);
  }
  throw Error(`waited 15 seconds for magic link for ${email} in ${mail}`);
}
async function cards(page) {
  return page.evaluate(() => {
    const v = window.BeeZillaWhiteboard.current().seeing();
    for (const c of [...(v.items || []), ...(v.offItems || [])])
      if (c.file) c.url = "/api/buzzy/assets/" + encodeURIComponent(c.file);
    return v;
  });
}
try {
  const browser = await chromium.connectOverCDP(cdp);
  const context = browser.contexts()[0];
  if (!context) throw Error("CDP default context unavailable");
  let page;
  if (cmd === "start") {
    const { email, cookie } = await signIn();
    const i = cookie.indexOf("=");
    await context.addCookies([
      {
        name: cookie.slice(0, i),
        value: cookie.slice(i + 1),
        domain: new URL(origin).hostname,
        path: "/",
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ]);
    page = await context.newPage();
    await page.route(/openpanel\.dev/, (r) => r.abort());
    // The supplied headless browser is used only for this test; mute this tab, not system audio.
    await page.addInitScript(() => {
      Object.defineProperty(HTMLMediaElement.prototype, "muted", {
        get() {
          return true;
        },
        set(_) {},
        configurable: true,
      });
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        this.volume = 0;
        return play.call(this);
      };
      window.AudioContext = window.webkitAudioContext = class {
        constructor() {
          throw new Error("Audio disabled for test tab");
        }
      };
    });
    await page.goto(origin + "/buzzy/talk", { waitUntil: "domcontentloaded" });
    if (!(await page.evaluate(() => document.createElement("audio").muted)))
      throw Error("test-tab audio mute could not be verified");
    await page.waitForSelector("#chatInput", { timeout: 30000 });
    await page.evaluate(() =>
      document
        .querySelector("#chatInput")
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    await page.waitForFunction(() => window.BeeZillaWhiteboard?.current(), null, {
      timeout: 30000,
    });
    writeFileSync(
      path.join(out, "state.json"),
      JSON.stringify({ cookie, email, tabUrl: page.url() }, null, 2),
    );
    console.log(JSON.stringify({ email, tabUrl: page.url() }));
  } else {
    if (!existsSync(path.join(out, "state.json")))
      throw Error("state.json missing; run start first");
    const state = JSON.parse(readFileSync(path.join(out, "state.json"), "utf8"));
    page = context.pages().find((p) => p.url() === state.tabUrl);
    if (!page) throw Error(`persistent tab not found: ${state.tabUrl}`);
    await page.route(/openpanel\.dev/, (r) => r.abort());
    if (cmd === "upload") {
      if (!args.length) throw Error("upload needs file paths");
      for (const f of args) if (!existsSync(f)) throw Error(`file not found: ${f}`);
      for (let offset = 0; offset < args.length; offset += 12) {
        const batch = args.slice(offset, offset + 12);
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout: 15000 }),
          page.locator('.wb-tool[data-tool="upload"]').click({ timeout: 15000 }),
        ]);
        await chooser.setFiles(batch);
        await page.waitForFunction(
          (names) => {
            const all = [...document.querySelectorAll(".wb-world > .wb-card")];
            return (
              names.every((n) => all.some((c) => c.getAttribute("aria-label") === `Picture: ${n}` && c.querySelector("img[src]"))) &&
              !document.body.innerText.includes("Adding to your Library…")
            );
          },
          batch.map((f) => path.basename(f)),
          { timeout: 120000 },
        );
      }
      console.log(JSON.stringify(await cards(page), null, 2));
    } else if (cmd === "board") console.log(JSON.stringify(await cards(page), null, 2));
    else if (cmd === "point") {
      if (!args[0]) throw Error("point needs title substring");
      await page.evaluate(() => window.scrollTo(0, 0));
      // Work with the visible board; do not use locator.hover(), which can scroll the canvas.
      let target = await page.evaluate((t) => {
        const c = [...document.querySelectorAll(".wb-world > .wb-card")].find((e) =>
          (e.getAttribute("aria-label") || "").includes(t),
        );
        if (!c) return null;
        const r = c.getBoundingClientRect();
        for (let y = r.top + 3; y < r.bottom - 2; y += 3)
          for (let x = r.left + 3; x < r.right - 2; x += 3) {
            const e = document.elementFromPoint(x, y);
            if (e && e.closest(".wb-card") === c && e.closest(".wb-canvas"))
              return { x, y, id: c.dataset.id };
          }
        return null;
      }, args[0]);
      if (!target) {
        // Move the board using its hand tool until the card is in the viewport.
        await page.getByRole("button", { name: "Move the board (H)" }).click();
        for (let i = 0; i < 8 && !target; i++) {
          const geometry = await page.evaluate((t) => {
            const c = [...document.querySelectorAll(".wb-world > .wb-card")].find((e) =>
              (e.getAttribute("aria-label") || "").includes(t),
            );
            const a = document.querySelector(".wb-canvas").getBoundingClientRect();
            if (!c) return null;
            const r = c.getBoundingClientRect();
            return {
              x: a.left + a.width * 0.7,
              y: a.top + a.height * 0.55,
              dx: Math.max(-140, Math.min(140, a.left + a.width * 0.7 - (r.left + r.width / 2))),
              dy: Math.max(-100, Math.min(100, a.top + a.height * 0.55 - (r.top + r.height / 2))),
            };
          }, args[0]);
          if (!geometry) break;
          const { x, y, dx, dy } = geometry;
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y + dy, { steps: 10 });
          await page.mouse.up();
          await sleep(200);
          target = await page.evaluate((t) => {
            const c = [...document.querySelectorAll(".wb-world > .wb-card")].find((e) =>
              (e.getAttribute("aria-label") || "").includes(t),
            );
            if (!c) return null;
            const r = c.getBoundingClientRect();
            for (let y = r.top + 3; y < r.bottom - 2; y += 3)
              for (let x = r.left + 3; x < r.right - 2; x += 3) {
                const e = document.elementFromPoint(x, y);
                if (e && e.closest(".wb-card") === c && e.closest(".wb-canvas"))
                  return { x, y, id: c.dataset.id };
              }
            return null;
          }, args[0]);
        }
      }
      if (!target)
        throw Error("No visible, unobstructed point on the requested card after panning");
      // Overlapping cards can occupy the same pixels. Try exposed points until
      // the board itself confirms the intended focus, not just a DOM hit.
      const candidates = await page.evaluate((t) => {
        const c = [...document.querySelectorAll(".wb-world > .wb-card")].find((e) =>
          (e.getAttribute("aria-label") || "").includes(t),
        );
        const r = c.getBoundingClientRect(),
          out = [];
        for (let y = r.top + 4; y < r.bottom - 3; y += 4)
          for (let x = r.left + 4; x < r.right - 3; x += 4) {
            const e = document.elementFromPoint(x, y);
            if (e && e.closest(".wb-card") === c && e.closest(".wb-canvas"))
              out.push({ x, y, id: c.dataset.id });
          }
        return out.reverse();
      }, args[0]);
      let view;
      for (const candidate of candidates) {
        await page.mouse.move(candidate.x, candidate.y);
        await sleep(40);
        view = await cards(page);
        if (view.focus?.id === candidate.id) {
          target = candidate;
          break;
        }
      }
      await sleep(700);
      view = await cards(page);
      if (view.focus?.id !== target.id)
        throw Error(
          "Mouse moved to card, but board did not confirm focus: " + JSON.stringify(view.focus),
        );
      console.log(JSON.stringify({ pointed: args[0], target, view }));
    } else if (cmd === "shot") {
      if (!args[0]) throw Error("shot needs output path");
      await page.screenshot({ path: args[0] });
      console.log(JSON.stringify({ file: args[0] }));
    } else if (cmd === "say") {
      const message = args[0];
      if (!message) throw Error("say needs a message");
      const n = Array.from({ length: 10000 }, (_, i) => i + 1).find(
        (i) => !existsSync(path.join(out, `turn-${i}`)),
      );
      const dir = path.join(out, `turn-${n}`);
      mkdirSync(dir);
      // Capture the completed SSE response without intercepting or changing it.
      const responsePromise = page
        .waitForResponse(
          (r) => new URL(r.url()).pathname === "/api/buzzy/chat" && r.request().method() === "POST",
          { timeout: 960000 },
        )
        .then(async (r) => {
          const body = await r.text();
          const frames = body.split(/\r?\n\r?\n/);
          const done = frames.filter((f) => /^event:\s*done\s*$/m.test(f)).pop();
          if (!done) throw Error("Chat stream ended without done event");
          return JSON.parse(
            done
              .split(/\r?\n/)
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trim())
              .join("\n"),
          );
        });
      // The response can fail while the UI is still waiting; mark the rejection
      // handled immediately, then report it when the turn is collected below.
      responsePromise.catch(() => {});
      const before = await page.locator("#chatMessages .bubble:not(.me):not(.streaming)").count();
      const started = Date.now();
      await page.locator("#chatInput").fill(message);
      await page.locator("#chatInput").press("Enter");
      // A completed turn has a new non-streaming assistant bubble, no thinking indicator,
      // and an enabled composer. Then require stable reply text for two seconds.
      let last = null,
        stable = 0,
        reply = "",
        completed = false,
        failure = "",
        sawBusy = false;
      while (Date.now() - started < 16 * 60 * 1000) {
        const s = await page.evaluate(() => ({
          texts: [
            ...document.querySelectorAll("#chatMessages .bubble:not(.me):not(.streaming)"),
          ].map((e) => e.innerText),
          busy:
            !!document.querySelector("#thinkingIndicator, #chatMessages .streaming") ||
            document.querySelector("#chatInput").disabled ||
            document.querySelector("#chatSend").disabled,
          error: document.querySelector("#chatError:not(.hidden)")?.innerText || "",
        }));
        if (s.busy) sawBusy = true;
        if (sawBusy && s.error && !(await page.locator("#chatInput").isDisabled())) {
          failure = s.error;
          break;
        }
        if (s.texts.length > before && !(await page.locator("#chatInput").isDisabled())) {
          if (s.texts[0] === last) stable++;
          else {
            last = s.texts[0];
            stable = 0;
          }
          if (stable >= 2) {
            reply = s.texts[0];
            completed = true;
            break;
          }
        }
        await sleep(1000);
      }
      if (!completed && !failure)
        failure = "Waited 16 minutes for a new stable assistant reply and usable send button.";
      const elapsedMs = Date.now() - started;
      const links = completed
        ? await page.evaluate(() => {
            let b = document.querySelector("#chatMessages .bubble:not(.me):not(.streaming)");
            const nodes = [b];
            for (
              let x = b?.nextElementSibling;
              x && !x.classList.contains("bubble");
              x = x.nextElementSibling
            )
              nodes.push(x);
            return [
              ...new Set(
                nodes
                  .flatMap((n) =>
                    [
                      ...n.querySelectorAll("a[href],img[src],video[src],audio[src],source[src]"),
                    ].map((e) => e.href || e.src),
                  )
                  .filter(Boolean),
              ),
            ];
          })
        : [];
      const downloads = [];
      for (const [i, url] of links.entries()) {
        try {
          const d = await page.evaluate(async (u) => {
            let r = await fetch(u, { credentials: "same-origin" });
            let a = new Uint8Array(await r.arrayBuffer());
            let s = "";
            for (let i = 0; i < a.length; i += 32768)
              s += String.fromCharCode(...a.subarray(i, i + 32768));
            return {
              ok: r.ok,
              status: r.status,
              type: r.headers.get("content-type"),
              base64: btoa(s),
            };
          }, url);
          if (!d.ok) throw Error(`HTTP ${d.status}`);
          const b = Buffer.from(d.base64, "base64");
          let name;
          try {
            name = decodeURIComponent(new URL(url).pathname.split("/").pop()) || `file-${i + 1}`;
          } catch {
            name = `file-${i + 1}`;
          }
          name = name.replace(/[^\w.-]/g, "_");
          name = `${i + 1}-${name}`;
          writeFileSync(path.join(dir, name), b);
          let frames = null,
            gifError = null;
          try {
            frames = gifFrames(b);
          } catch (e) {
            gifError = e.message;
          }
          downloads.push({
            url,
            name,
            contentType: d.type,
            bytes: b.length,
            isGif: ["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString("ascii")),
            frames,
            gifError,
          });
        } catch (e) {
          downloads.push({ url, error: e.message });
        }
      }
      if (reply)
        await page
          .locator("#chatMessages .bubble:not(.me):not(.streaming)")
          .first()
          .screenshot({ path: path.join(dir, "reply.png") });
      else await page.screenshot({ path: path.join(dir, "reply.png") });
      await page.screenshot({ path: path.join(dir, "board.png") });
      let data = {};
      let captureError = null;
      if (completed) {
        try {
          data = await responsePromise;
        } catch (e) {
          captureError = e.message;
        }
      }
      const assets = [];
      mkdirSync(path.join(out, "gifs"), { recursive: true });
      for (const animation of data.animations || []) {
        for (const key of ["gif", "sheet", "staged"]) {
          const asset = animation[key];
          if (!asset?.url) continue;
          const title = animation.title.replace(/\.[^.]+$/, "").replace(/[^\w.-]/g, "_");
          const name =
            key === "sheet"
              ? `frames-${title}.png`
              : key === "gif"
                ? `anim-${title}.gif`
                : `staged-${title}.gif`;
          try {
            const response = await context.request.get(new URL(asset.url, origin).href);
            if (!response.ok()) throw Error(`HTTP ${response.status()}`);
            const bytes = await response.body();
            const file = path.join(out, "gifs", name);
            writeFileSync(file, bytes);
            assets.push({
              key,
              title: animation.title,
              file,
              bytes: bytes.length,
              frames: key === "sheet" ? null : gifFrames(bytes),
            });
          } catch (e) {
            assets.push({ key, title: animation.title, error: e.message });
          }
        }
      }
      const result = {
        message,
        reply,
        animations: data.animations || [],
        animationsLeft: data.animationsLeft || 0,
        artifacts: data.artifacts || [],
        actions: data.actions || [],
        captureError,
        assets,
        completed,
        failure,
        elapsedMs,
        links,
        downloads,
        board: await cards(page),
        pageError: await page.locator("#chatError:not(.hidden)").allTextContents(),
      };
      writeFileSync(path.join(dir, "turn.json"), JSON.stringify(result, null, 2));
      console.log(JSON.stringify(result, null, 2));
      if (failure) process.exit(1);
    } else throw Error("commands: start, upload, point, say, board, shot");
  }
  process.exit(0);
} catch (e) {
  console.error(JSON.stringify({ error: e.message }));
  process.exit(1);
}
