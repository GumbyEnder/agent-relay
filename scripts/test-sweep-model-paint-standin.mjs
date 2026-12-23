// BZ049: a green board-paint probe must prove its own provider handled the repaint.
// Included by run-sweep-tests.mjs in test:ci; no browser, real account or provider needed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { checkPaintStandin } from "./lib/paint-standin-check.mjs";

async function listen(server) {
  for (;;) {
    const port = 40000 + Math.floor(Math.random() * 20000);
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      server.removeAllListeners("error");
      return port;
    } catch (error) { if (error.code !== "EADDRINUSE") throw error; }
  }
}

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z/AfAAQAAf8iCjrwAAAAAElFTkSuQmCC";
const standin = { images: 7 }; // prove a delta, rather than accepting an old call
let calls = 1, reply = image, status = 200;
const app = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  assert.equal(req.url, "/api/buzzy/art");
  assert.equal(req.headers.cookie, "session_token=local-test");
  assert.equal(body.action, "repaint3d");
  assert.equal(body.crop, image);
  assert.equal(body.mask, image);
  standin.images += calls;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: status === 200, image: reply }));
});

async function probe(origin, port) {
  const env = Object.fromEntries(["PATH", "HOME", "TMPDIR"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  // Even a regression must never fall back to launching a browser. This invalid
  // CDP address also makes an accidental attempt to pass preflight fail promptly.
  Object.assign(env, { BZ_PROBE_COOKIE: "session_token=local-test", BZ_PROBE_STANDIN_PORT: port, BZ_PROBE_CDP: "invalid-cdp-url" });
  const child = spawn(process.execPath, [new URL("./probe-paint-on-board.mjs", import.meta.url).pathname, origin], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
  try {
    const [code, signal] = await once(child, "exit");
    assert.equal(signal, null, "probe must clean up and exit on failure without hanging");
    assert.notEqual(code, 0, output);
    assert.doesNotMatch(output, /all checks passed|SKIP/);
    return output;
  } finally { clearTimeout(timer); }
}

try {
  const origin = `http://127.0.0.1:${await listen(app)}`;
  for (const port of ["", "0", "NaN", "1.5", "65536"]) {
    assert.match(await probe(origin, port), /BZ_PROBE_STANDIN_PORT must name a local stand-in port/);
  }
  console.log("PASS missing and invalid stand-in settings fail before auth or browser work");
  await checkPaintStandin(origin, "session_token=local-test", standin, image);
  assert.equal(standin.images, 8);
  console.log("PASS a new stand-in call and its returned image are accepted");
  for (const n of [0, 2]) {
    calls = n;
    await assert.rejects(checkPaintStandin(origin, "session_token=local-test", standin, image), /did not reach this probe's stand-in exactly once/);
  }
  calls = 1; reply = "data:image/png;base64,d3JvbmctcHJvdmlkZXI=";
  await assert.rejects(checkPaintStandin(origin, "session_token=local-test", standin, image), /did not reach/);
  reply = image; status = 503;
  await assert.rejects(checkPaintStandin(origin, "session_token=local-test", standin, image), /HTTP 503/);
  console.log("PASS stale counts, duplicate calls, wrong image and failed responses are rejected");
  status = 200; calls = 0;
  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  assert.match(await probe(origin, String(port)), /did not reach this probe's stand-in exactly once.*0 image calls/);
  // The failed probe must have released the stand-in listener it owned.
  await new Promise((resolve, reject) => { reservation.once("error", reject); reservation.listen(port, "127.0.0.1", resolve); });
  await new Promise((resolve) => reservation.close(resolve));
  console.log("PASS a successful response from another provider fails the actual probe and releases its port");
} finally {
  await new Promise((resolve) => app.close(resolve));
}
