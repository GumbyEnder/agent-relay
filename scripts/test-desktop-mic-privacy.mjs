// node --test scripts/test-desktop-mic-privacy.mjs
// Real page, preload, UI log handler and log formatter. Only in-memory fixtures:
// no audio, real devices, filesystem writes, clipboard, account or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { mayUseBridge } from "../desktop/window-rules.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const html = read("public/buzzy/settings.html");
const preload = read("desktop/preload.cjs");
const main = read("desktop/main.mjs");
const logger = read("desktop/logger.mjs");
const speech = "synthetic private phrase 9472";

function bridge(window, log) {
  const handlers = new Map();
  // Keep the real formatting and truncation through appendFileSync. Substitute
  // only the destination and Electron transport, never the renderer log text.
  const format = logger.match(/export (function logLine\([\s\S]*?\n})/)[1];
  const wrap = main.match(/const wrap = \(fn\) => async [\s\S]*?\n {4}};/)[0];
  const handler = main.match(/ipcMain\.handle\("beezilla:app:log",[\s\S]*?\n {4}}\)\);/)[0];
  runInNewContext([format, wrap, handler].join("\n"), {
    ipcMain: { handle: (id, fn) => handlers.set(id, fn) }, process: { env: {} }, mayUseBridge, runtimeBase: "http://127.0.0.1:7331",
    file: "memory:main.log", appendFileSync: (file, line) => log.push(line),
  });
  const electron = {
    contextBridge: { exposeInMainWorld: (key, api) => { window[key] = api; } },
    ipcRenderer: { async invoke(id, value) {
      if (handlers.has(id)) return handlers.get(id)({ senderFrame: { url: "http://127.0.0.1:7331/buzzy/settings.html" } }, value);
      return { ok: true, data: { version: "fixture" } };
    } },
  };
  runInNewContext(preload, { require(id) { assert.equal(id, "electron"); return electron; } });
}

async function check(response, { blocked = false } = {}) {
  const logs = [], requests = [], copies = [];
  const nodes = {};
  const $ = id => nodes[id];
  const radios = () => [$("provider-beezilla"), $("provider-byok")];
  for (const [, id] of html.matchAll(/\bid="([\w-]+)"/g)) {
    nodes[id] = {
      listeners: {}, value: "", textContent: "", style: {}, classList: { toggle() {} },
      querySelectorAll: () => [], addEventListener(type, fn) { this.listeners[type] = fn; },
      click() { return this.listeners.click(); },
    };
  }
  $("provider-beezilla").checked = true;
  $("provider-beezilla").value = "beezilla";
  const document = { getElementById: $, querySelector: () => radios()[0], querySelectorAll: radios };
  const navigator = {
    userAgent: "fixture",
    mediaDevices: { getUserMedia: async () => ({
      getAudioTracks: () => [{ label: "Fixture", readyState: "live", muted: false, getSettings: () => ({ sampleRate: 16000 }) }],
    }) },
    clipboard: { async writeText(text) { copies.push(text); if (blocked) throw new Error("blocked"); } },
  };
  class Recorder {
    start() { this.state = "recording"; }
    stop() { this.state = "inactive"; this.onstop(); }
  }
  const window = { MediaRecorder: Recorder };
  bridge(window, logs);
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    window, navigator, document, Blob, MediaRecorder: Recorder, setTimeout: queueMicrotask,
    fetch: async (path, init) => {
      requests.push([path, init.method, init.body.size]);
      if (response instanceof Error) throw response;
      return { ok: response.ok, status: response.ok ? 200 : 422, json: async () => response };
    },
  });
  await $("mic-test").click();
  await $("mic-copy").click();
  assert.deepEqual(requests, [["/api/buzzy/transcribe", "POST", 0]]);
  assert.equal(copies.length, 1);
  assert.match(logs.join(""), /\[ui\] mic: recorded/);
  assert.match(copies[0], /device: Fixture/);
  return { $, log: logs.join(""), copied: copies[0] };
}

test("spoken text stays visible in Settings but never appears in the log", async () => {
  const f = await check({ ok: true, text: speech, model: "fixture", ms: 9 });
  assert.ok(f.$("mic-result").textContent.includes(speech));
  assert.ok(!f.log.includes(speech), "speech reached the main.log writer");
});

test("Copy diagnostics reports an outcome, not the transcript", async () => {
  const f = await check({ ok: true, text: speech, model: "fixture", ms: 9 });
  assert.ok(!f.copied.includes(speech), "speech reached the clipboard");
  assert.match(f.copied, /last result: speech detected/);
  const empty = await check({ ok: true, text: "" });
  assert.match(empty.copied, /last result: no words detected/);
});

test("provider error text and thrown exceptions do not enter logs or diagnostics", async () => {
  for (const response of [{ ok: false, error: speech, text: speech }, new Error(speech)]) {
    const f = await check(response);
    assert.ok(!f.log.includes(speech));
    assert.ok(!f.copied.includes(speech));
    assert.match(f.copied, /last result: .*failed/);
  }
});

test("blocked clipboard uses the same safe fallback without replacing the local result", async () => {
  const f = await check({ ok: true, text: speech, model: speech }, { blocked: true });
  assert.ok(!f.log.includes(speech));
  assert.ok(!f.copied.includes(speech));
  assert.ok(f.$("mic-result").textContent.includes(speech));
  assert.equal(f.$("mic-diagnostics").textContent, f.copied);
  assert.equal(f.$("mic-diagnostics").hidden, false);
});
