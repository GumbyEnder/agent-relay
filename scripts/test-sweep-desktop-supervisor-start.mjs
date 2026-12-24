// The start of the app's runtime, with a stand-in launcher (desktop/supervisor.mjs).
//  - A runtime that was killed leaves runtime.json behind, and the next one takes the same port. The
//    window must get the new token: with the old one every page came up signed out.
//  - A launcher that dies is reported at once, not after the whole wait.
//  - In a restart (saving a key does one) the old launcher can end after the new one began. That end
//    must not count as the new one's.
//  - Two starts at once are one launcher, and a restart keeps the port the open window is on.
//  - Stopping ends BeeZilla, never the program that got a crashed runtime's number.
//
// Run: node scripts/test-sweep-desktop-supervisor-start.mjs   (run by run-sweep-tests.mjs)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeSupervisor } from "../desktop/supervisor.mjs";

const root = mkdtempSync(join(tmpdir(), "bz-supervisor-"));
const dataDir = join(root, "data");
mkdirSync(join(root, "scripts"));
mkdirSync(dataDir);
const launcher = (code) => writeFileSync(join(root, "scripts/beezilla-local.mjs"), code);

// Answers like a runtime that is up, for whoever asks on this port.
const server = createServer((_req, res) => res.end("{}"));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { port } = server.address();
const launched = []; // every supervisor made here, so a failed check leaves no launcher running
const supervise = () => { const s = new RuntimeSupervisor({ root, dataDir }); launched.push(s); return s; };
const handshake = (token, pid) => JSON.stringify({ pid, host: "127.0.0.1", port, token });

try {
  writeFileSync(join(dataDir, "runtime.json"), handshake("from-the-killed-one", 1));
  launcher(`import { writeFileSync } from "node:fs";
    setTimeout(() => writeFileSync(process.env.BZ_DATA_DIR + "/runtime.json",
      JSON.stringify({ pid: process.pid, host: "127.0.0.1", port: ${port}, token: "new" })), 900);
    setInterval(() => {}, 1000);`);
  const up = supervise();
  const rt = await up.start({ timeoutMs: 15_000 });
  assert.equal(rt.token, "new", "the window was handed the killed runtime's token");
  console.log("  ok   the token of a killed runtime is never handed to the window");

  up.child.kill("SIGKILL");
  rmSync(join(dataDir, "runtime.json"), { force: true });
  launcher("process.exit(3);");
  const began = Date.now();
  await assert.rejects(supervise().start({ timeoutMs: 15_000 }), /process exited/);
  assert.ok(Date.now() - began < 8_000, `it took ${Date.now() - began} ms to say the runtime had died`);
  console.log("  ok   a launcher that dies is reported at once");

  launcher(`import { createServer } from "node:http";
    import { rmSync, writeFileSync } from "node:fs";
    const file = process.env.BZ_DATA_DIR + "/runtime.json";
    const server = createServer((_req, res) => res.end("{}")).listen(0, "127.0.0.1", () => writeFileSync(file,
      JSON.stringify({ pid: process.pid, host: "127.0.0.1", port: server.address().port, token: "of " + process.pid })));
    process.on("SIGTERM", () => { server.close(); server.closeAllConnections(); rmSync(file, { force: true }); setTimeout(() => process.exit(0), 900); });`);
  const again = supervise();
  const old = await again.start({ timeoutMs: 15_000 });
  await again.stop();
  const next = await again.start({ timeoutMs: 15_000 });
  assert.notEqual(next.token, old.token);
  await new Promise((r) => setTimeout(r, 1500)); // the old launcher is gone by now
  assert.equal(again.runtime?.token, next.token, "the end of the old launcher took the new runtime away");
  console.log("  ok   the last launcher's end doesn't count as the next one's");
  await again.stop();

  const starts = join(root, "starts");
  launcher(`import { createServer } from "node:http";
    import { appendFileSync, rmSync, writeFileSync } from "node:fs";
    const file = process.env.BZ_DATA_DIR + "/runtime.json";
    appendFileSync(${JSON.stringify(starts)}, (process.env.PORT ?? "any") + "\\n");
    const server = createServer((_req, res) => res.end("{}")).listen(0, "127.0.0.1", () => setTimeout(() => writeFileSync(file,
      JSON.stringify({ pid: process.pid, host: "127.0.0.1", port: server.address().port, token: "of " + process.pid })), 500));
    process.on("SIGTERM", () => { rmSync(file, { force: true }); process.exit(0); });`);
  const { PORT: outer, ...rest } = process.env;
  process.env = rest;
  const one = supervise();
  const both = await Promise.all([one.start({ timeoutMs: 15_000 }), one.start({ timeoutMs: 15_000 })]);
  assert.equal(both[0].token, both[1].token);
  assert.equal(readFileSync(starts, "utf8"), "any\n", "two starts at once made two launchers on one database");
  await one.stop();
  const restarted = one.start({ timeoutMs: 15_000 });
  await one.stop();
  await restarted;
  assert.equal(one.runtime, null, "stopped while it was starting, it stayed up");
  assert.equal(readFileSync(starts, "utf8"), `any\n${both[0].port}\n`, "a restart has to ask for the port the window is on");
  if (outer !== undefined) process.env.PORT = outer;
  console.log("  ok   two starts at once are one, a restart asks for the same port, and a stop waits for a start");

  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    const closed = createServer();
    await new Promise((r) => closed.listen(0, "127.0.0.1", r));
    const gone = closed.address().port;
    await new Promise((r) => closed.close(r));
    writeFileSync(join(dataDir, "runtime.json"), JSON.stringify({ pid: bystander.pid, host: "127.0.0.1", port: gone, token: "x" }));
    await supervise().stop();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(bystander.signalCode ?? bystander.exitCode, null, "it ended a program that only has the crashed runtime's old number");
    assert.ok(!existsSync(join(dataDir, "runtime.json")));
  } finally { bystander.kill("SIGKILL"); }
  console.log("  ok   a crashed runtime's old number ends nobody");
} finally {
  for (const s of launched) s.child?.kill("SIGKILL");
  server.close();
  server.closeAllConnections();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
