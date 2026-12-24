/**
 * The packaged app's own window: the installed program is opened as a person would open it on a new
 * computer, and looked at through Chromium's DevTools. What it shows first, whether anything in it
 * broke, the Settings window from the menu, the microphone, copying, full screen, an own AI key
 * and a message, and closing it. Pictures of what was on the screen go to /tmp and into the log.
 *
 *   node desktop/smoke-window.mjs [path of the packaged program]
 *
 * Linux needs a display or xvfb-run. Exit codes: 0 passed (or skipped, said in words), 1 a step
 * failed, 2 nothing to test. On GitHub a missing display is a failure. Not in the installer.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HERE, STANDIN_SAYS, isLoopback, must, packagedApp, processesWith, redactor, sleep, standInModel, stepper, until } from "./smoke-kit.mjs";

/** What a new person may see first: getting started, or Talk itself. */
const FIRST_PAGE = /^\/buzzy\/(getting-started|talk)$/;
/**
 * Addresses the window itself may ask for beyond this computer: the update check and nothing else.
 * The run chooses Lockdown, where Chromium's spelling dictionary (from Google) isn't fetched either.
 */
const MAY_ASK = [/(^|\.)github\.com$/, /(^|\.)githubusercontent\.com$/];

const program = process.argv[2] || packagedApp()?.program;
if (!program || !existsSync(program)) {
  console.error("smoke-window: no packaged program found.");
  process.exit(2);
}
const needsDisplay = process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
if (needsDisplay && spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).error) {
  console.log("SKIP  smoke-window: there is no display and no xvfb-run here, so the window was NOT opened.");
  process.exit(process.env.CI ? 1 : 0);
}

const VERSION = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8")).version;
const work = mkdtempSync(join(tmpdir(), "bz-window-"));
const data = join(work, "data");
const mark = `BZ_DATA_DIR=${data}`;
const netLog = join(work, "net.json");
const { hide, clean } = redactor();
const log = [];
const { step, done } = stepper("smoke-window", { log: () => log, clean });

const theirKey = "sk-practice-" + randomBytes(18).toString("base64url");
hide(theirKey);
const model = await standInModel({ key: theirKey });

const freePort = () => new Promise((ok, no) => {
  const s = createServer().once("error", no).listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});

// ── a small DevTools client ──────────────────────────────────────────────
const inFlight = new Set();
class Tab {
  static async open(url) {
    const tab = new Tab();
    tab.socket = new WebSocket(url);
    await new Promise((ok, no) => { tab.socket.onopen = ok; tab.socket.onerror = () => no(new Error("DevTools closed the door")); });
    tab.next = 1;
    tab.waiting = new Map();
    tab.wrong = [];
    tab.asked = [];
    tab.socket.onmessage = ({ data: text }) => tab.#got(JSON.parse(text));
    tab.socket.onclose = () => { for (const w of tab.waiting.values()) w.no(new Error("the window closed")); tab.waiting.clear(); };
    inFlight.add(tab);
    return tab;
  }
  #got(m) {
    if (m.id) {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.error) w?.no(new Error(m.error.message)); else w?.ok(m.result);
      return;
    }
    const p = m.params ?? {};
    if (m.method === "Runtime.exceptionThrown") this.wrong.push(`uncaught: ${p.exceptionDetails.exception?.description ?? p.exceptionDetails.text}`.slice(0, 500));
    if (m.method === "Runtime.consoleAPICalled" && p.type === "error") this.wrong.push(`console.error: ${p.args.map((a) => a.value ?? a.description).join(" ")}`.slice(0, 500));
    // Files a page is made of. What an API answered shows as its own line: a refusal can be right.
    if (m.method === "Network.requestWillBeSent") this.asked.push({ id: p.requestId, url: p.request.url, type: p.type });
    if (m.method === "Network.responseReceived" && p.response.status >= 400 && ["Document", "Script", "Stylesheet", "Image", "Font"].includes(p.type)) this.wrong.push(`${p.response.status} for ${p.response.url}`);
    if (m.method === "Network.loadingFailed" && !p.canceled && p.errorText !== "net::ERR_ABORTED") {
      this.wrong.push(`${p.errorText} for ${this.asked.find((a) => a.id === p.requestId)?.url ?? "a request"}`);
    }
  }
  send(method, params = {}, ms = 30_000) {
    const id = this.next++;
    return new Promise((ok, no) => {
      const late = setTimeout(() => { this.waiting.delete(id); no(new Error(`${method} had no answer in ${ms / 1000} s`)); }, ms);
      this.waiting.set(id, { ok: (r) => { clearTimeout(late); ok(r); }, no: (e) => { clearTimeout(late); no(e); } });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async watch() {
    await Promise.all(["Runtime.enable", "Network.enable", "Page.enable"].map((m) => this.send(m)));
    return this;
  }
  async run(code, { gesture = false, ms = 60_000 } = {}) {
    const r = await this.send("Runtime.evaluate", { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: gesture }, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  /** Loads the page again with everything above already listening. */
  async load(url) {
    this.wrong = [];
    await (url ? this.send("Page.navigate", { url }) : this.send("Page.reload", { ignoreCache: true }));
    await sleep(500);
    await until("the page to finish loading", () => this.run("return document.readyState === 'complete'"), 40_000);
    await sleep(2500);
  }
  async picture(name) {
    const { data: jpeg } = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 45 });
    const file = join(tmpdir(), `bz-window-${name}.jpg`);
    writeFileSync(file, Buffer.from(jpeg, "base64"));
    const kb = Math.round((jpeg.length * 3) / 4 / 1024);
    if (kb > 150) return `${file}, ${kb} KB, too big for the log`;
    pictures.push([name, jpeg]);
    return `${file}, ${kb} KB`;
  }
}
const pictures = [];
const targets = async (port) => (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
const pageAt = (port, wanted) => until(`a window with ${wanted}`, async () => (await targets(port)).find((t) => t.type === "page" && wanted.test(URL.canParse(t.url) ? new URL(t.url).pathname : "")), 60_000);
/** Is it there, big enough to press, and not covered up by nothing being drawn? */
const seen = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return "missing"; const r = e.getBoundingClientRect(), s = getComputedStyle(e);
  return r.width > 8 && r.height > 8 && s.visibility !== "hidden" && s.display !== "none" ? "seen" : "there, but not shown"; })()`;

// ── the app ──────────────────────────────────────────────────────────────
const [debugPort, mainPort] = [await freePort(), await freePort()];
for (const dir of ["home", "data", "logs", "config", "state", "files"]) mkdirSync(join(work, dir));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BZ_|DATABASE_URL|BETTER_AUTH|AUTH_SECRET|VITE_|PORT$|HOST$|NITRO_|NODE_OPTIONS|ELECTRON_RUN_AS_NODE|HTTPS?_PROXY$|ALL_PROXY$)/i.test(k)));
Object.assign(env, {
  HOME: join(work, "home"), XDG_CONFIG_HOME: join(work, "config"), XDG_STATE_HOME: join(work, "state"),
  BZ_DATA_DIR: data, BZ_LOG_DIR: join(work, "logs"), BZ_FILES_DIR: join(work, "files"),
});
const args = [
  program, "--no-sandbox", `--remote-debugging-port=${debugPort}`, "--remote-allow-origins=*", `--inspect=127.0.0.1:${mainPort}`,
  `--log-net-log=${netLog}`, "--use-fake-device-for-media-stream", "--lang=en-US",
];
const child = needsDisplay
  ? spawn("xvfb-run", ["-a", "--server-args=-screen 0 1366x900x24", ...args], { env, stdio: ["ignore", "pipe", "pipe"] })
  : spawn(args[0], args.slice(1), { env, stdio: ["ignore", "pipe", "pipe"] });
let ended = null;
child.on("exit", (code, signal) => { ended = { code, signal }; });
child.on("error", (err) => { ended = { code: null, signal: err.message }; });
for (const stream of [child.stdout, child.stderr]) stream.on("data", (b) => log.push(String(b).trimEnd()));

/** Code in the app's main process, where Electron itself can be asked. */
let main;
const inMain = (code) => main.run(`const { app, Menu, BrowserWindow } = process.getBuiltinModule("node:module")
  .createRequire(process.resourcesPath + "/app.asar/main.mjs")("electron"); ${code}`);

/** Settings as a person opens it, from the menu, whole and with everything already listening. */
async function openSettings() {
  await inMain(`Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label.startsWith("Settings")).click();`);
  const t = await pageAt(debugPort, /^\/buzzy\/settings\.html$/);
  const tab = await (await Tab.open(t.webSocketDebuggerUrl)).watch();
  await tab.load();
  return tab;
}
const closeSettings = async () => {
  await inMain(`BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("settings.html")).close();`);
  await until("Settings to close", async () => !(await targets(debugPort)).some((x) => x.url.includes("settings.html")), 10_000);
};

let win;
let origin;
let failed = false;
try {
  await step("the program starts and a BeeZilla window opens", async () => {
    const t = await until("the first window", async () => {
      must(!ended, "the program ended by itself", ended);
      return (await targets(debugPort)).find((x) => x.type === "page" && /^http:\/\/127\.0\.0\.1:\d+\/buzzy\//.test(x.url));
    }, 120_000, 500);
    origin = new URL(t.url).origin;
    main = await Tab.open((await until("the main process", () => targets(mainPort), 15_000))[0].webSocketDebuggerUrl);
    const windows = await until("a window called BeeZilla on the screen", async () => {
      const all = await inMain("return BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), shown: w.isVisible() }));");
      return all.some((w) => w.shown && /BeeZilla/i.test(w.title)) && all;
    }, 30_000);
    return windows.map((w) => w.title).join(" · ");
  });

  await step("a new person sees getting started or Talk, whole, with nothing broken in it", async () => {
    const t = await pageAt(debugPort, FIRST_PAGE);
    win = await (await Tab.open(t.webSocketDebuggerUrl)).watch();
    await win.load();
    const page = await win.run(`return { path: location.pathname, title: document.title, heading: document.querySelector("h1")?.innerText ?? "", words: document.body.innerText.trim().length };`);
    must(FIRST_PAGE.test(page.path), "it ended up somewhere else", page);
    must(/BeeZilla/i.test(page.title) && page.words > 60, "the page is blank or not BeeZilla", page);
    must(!win.wrong.length, "something in the page broke", win.wrong);
    return `${page.path}, "${page.title}", ${await win.picture("1-first")}`;
  });

  await step("the menu opens Settings, and Settings can talk to the app", async () => {
    const settings = await openSettings();
    const said = await settings.run(`const s = await window.beezilla.settings.get(), v = await window.beezilla.app.version(); return { ok: s.ok, inference: s.data?.inference ?? null, version: v.data?.version };`);
    must(said.ok && said.inference === null && said.version === VERSION, "the bridge does not answer as on a new install", said);
    must((await settings.run(`return ${seen("search-key")}`)) === "seen", "the settings form is not shown");
    must(!settings.wrong.length, "something in Settings broke", settings.wrong);
    const picture = await settings.picture("2-settings");
    await closeSettings();
    return `version ${said.version}, ${picture}`;
  });

  await step("Talk has its box and its microphone button", async () => {
    // Somebody who left getting started for later goes straight to Talk from then on.
    await win.run(`await fetch("/api/buzzy/getting-started", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ step: "welcome" }) });`);
    await win.run(`await fetch("/api/buzzy/privacy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "lockdown" }) });`);
    await win.load(`${origin}/buzzy/talk`);
    must((await win.run("return location.pathname")) === "/buzzy/talk", "Talk sent the owner away", await win.run("return location.href"));
    for (const id of ["chatInput", "micBtn"]) must((await win.run(`return ${seen(id)}`)) === "seen", `#${id} is not on the screen`, await win.run(`return ${seen(id)}`));
    must((await win.run(`return (await (await fetch("/api/auth/get-session")).json())?.user?.id`)) === "local_owner", "the window is not signed in as the owner");
    must(!win.wrong.length, "something in Talk broke", win.wrong);
    return win.picture("3-talk");
  });

  await step("the page may use the microphone, copy, and go full screen, and nothing more", async () => {
    await win.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    must(await win.run(`const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const live = s.getAudioTracks()[0].readyState; s.getTracks().forEach((t) => t.stop()); return live === "live";`, { gesture: true }), "the microphone gives nothing");
    must(await win.run(`await navigator.clipboard.writeText("copied"); return true;`, { gesture: true }), "copying failed");
    must(await win.run(`await document.documentElement.requestFullscreen(); const yes = !!document.fullscreenElement; await document.exitFullscreen(); return yes;`, { gesture: true }), "full screen failed");
    const where = await win.run(`return await new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("given"), (e) => r(e.code), { timeout: 5000 }));`);
    must(where !== "given", "the page was given the location");
  });

  await step("an own AI key saved in Settings answers the next message in the same window", async () => {
    // A Linux test machine has no keyring, so this goes through the app's own lock (secret-lock.mjs).
    // Windows and a Mac use their vault: that is for a person to try (docs/beezilla/DESKTOP-TEST-SHEET.md).
    const settings = await openSettings();
    const cfg = { provider: "byok", key: theirKey, baseUrl: model.url, model: "own-model" };
    const saved = await settings.run(`const r = await window.beezilla.settings.saveInference(${JSON.stringify(cfg)}); return { ok: r.ok, error: r.error, up: !!(r.data?.restarted || r.data?.started), reason: r.data?.reason, port: r.data?.port, whole: JSON.stringify(r).includes(${JSON.stringify(theirKey)}) };`, { ms: 120_000 });
    must(saved.ok && saved.up, "the key was not saved, or the app did not come back up", saved);
    must(!saved.whole, "the page was handed the whole key back");
    must(`http://127.0.0.1:${saved.port}` === origin, `BeeZilla moved from ${origin} to port ${saved.port} while the window was open`);
    await closeSettings();
    await win.load(`${origin}/buzzy/talk`);
    await until("the box to be ready", () => win.run(`const b = document.getElementById("chatInput"); return !b.disabled && !document.getElementById("chatSend").disabled;`), 20_000);
    await win.run(`document.getElementById("chatInput").focus();`);
    await win.send("Input.insertText", { text: "Please help me choose a birthday cake for Sam. Chocolate" });
    await until("the Send button", async () => (await win.run(`return ${seen("chatSend")}`)) === "seen", 5000);
    await win.run(`document.getElementById("chatSend").click();`, { gesture: true });
    await until("the answer in the window", () => win.run(`return document.body.innerText.includes(${JSON.stringify(STANDIN_SAYS)});`), 60_000);
    must(model.asked.length > 0 && model.asked.every((a) => a.keyOk), "it was not asked with that key", model.asked);
    must(!win.wrong.length, "something broke on the way", win.wrong);
    return win.picture("4-answer");
  });

  await step("closing the window ends the app, and nothing of it stays", async () => {
    // On a Mac an app stays when its last window closes, as Mac apps do: there it is quit.
    await inMain(`setTimeout(() => { BrowserWindow.getAllWindows().forEach((w) => w.close()); if (process.platform === "darwin") app.quit(); }, 1000);`);
    main.socket.close(); // Node waits for a debugger to leave before it ends
    await until("the program to end", () => ended, 45_000);
    must(ended.code === 0, "it ended badly", ended);
    must(!existsSync(join(data, "runtime.json")), "runtime.json is still there");
    await until("its processes to be gone", () => !processesWith(mark)?.length, 5000).catch(() => { throw new Error(`still running: ${JSON.stringify(processesWith(mark))}`); });
    const file = join(work, "logs", "main.log");
    must(existsSync(file) && /==== session start ====/.test(readFileSync(file, "utf8")), "there is no main.log to send in");
    must(!readFileSync(file, "utf8").includes(theirKey), "the key is in main.log");
  });

  await step("the window asked in Lockdown nobody outside this computer but the update check", () => {
    must(existsSync(netLog), "Chromium wrote no record of its requests, so nothing can be said about them");
    const hosts = new Set();
    for (const m of readFileSync(netLog, "utf8").matchAll(/"url":"((?:https?|wss?):\/\/[^"]+)"/g)) { try { hosts.add(new URL(m[1]).hostname); } catch { /* cut off at the end of the file */ } }
    must([...hosts].some(isLoopback), "the record holds not even the app's own pages", [...hosts]);
    // Chromium still asks for its spelling dictionary, but the address leads nowhere (main.mjs). Had
    // it answered, it would have sent the program on to a second gvt1 server, and that one fails here.
    const outside = [...hosts].filter((h) => !isLoopback(h) && h !== "redirector.gvt1.com");
    must(outside.every((h) => MAY_ASK.some((ok) => ok.test(h))), "it also asked", outside);
    return outside.length ? `asked ${outside.join(", ")}` : "asked nobody";
  });
  done();
} catch (err) {
  failed = true;
  if (!err?.shown) console.error(`FAIL  smoke-window: ${clean(err?.stack ?? err)}`);
  if (win && !ended) await win.picture("failed").then((p) => console.error(`      on the screen: ${p}`), () => {});
  writeFileSync(join(tmpdir(), "bz-smoke-window.log"), clean(log.join("\n")) + "\n");
} finally {
  for (const tab of inFlight) tab.socket.close();
  if (!ended) child.kill("SIGTERM");
  for (const p of processesWith(mark) ?? []) { try { process.kill(p.pid, "SIGKILL"); } catch { /* it ended meanwhile */ } }
  await model.close();
}
// To see one: copy the lines between its markers into `base64 -d > picture.jpg`.
for (const [name, jpeg] of pictures) {
  console.log(`-----BEGIN PICTURE ${name}.jpg-----\n${jpeg.match(/.{1,4000}/g).join("\n")}\n-----END PICTURE ${name}.jpg-----`);
}
await sleep(300);
try { rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { console.error("smoke-window: could not remove its own folder"); }
process.exit(failed ? 1 : 0);
