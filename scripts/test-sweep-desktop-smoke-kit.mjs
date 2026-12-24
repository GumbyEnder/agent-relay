// The tools the packaged-app tests judge with (desktop/smoke-kit.mjs, desktop/smoke-egress.cjs),
// checked here because a judge that sees nothing passes everything.
//
// Run: node scripts/test-sweep-desktop-smoke-kit.mjs   (run by run-sweep-tests.mjs)
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { filesHolding, isLoopback, outsideIn, processesWith, redactor, standInCloud, standInModel } from "../desktop/smoke-kit.mjs";

const work = mkdtempSync(join(tmpdir(), "bz-kit-"));
const model = await standInModel({ key: "the-right-key" });
const cloud = await standInCloud();
let done = 0;
const ok = (what) => { done++; console.log(`  ok   ${what}`); };
try {
  assert.deepEqual(outsideIn(`<script src="/buzzy/nav.js"></script><link rel="canonical" href="https://beezilla.net/"><a href="https://example.com">x</a>`), []);
  assert.deepEqual(outsideIn(`<script async src="https://cdn.example/x.js">`), ["https://cdn.example/x.js"]);
  assert.deepEqual(outsideIn(`<link rel="stylesheet" href="//cdn.example/x.css">`), ["//cdn.example/x.css"]);
  assert.deepEqual(outsideIn(`<script>s.src = "https://openpanel.dev/op1.js"</script>`), ["openpanel.dev"]);
  ok("a page that loads something from another site is seen, a plain link isn't one");

  const { hide, clean } = redactor();
  hide("a-known-secret");
  assert.equal(clean("x a-known-secret Bearer abcdefghijkl sk-abcdefghijkl y"), "x [hidden] Bearer [hidden] sk-[hidden] y");
  ok("a log is shown without its secrets");

  writeFileSync(join(work, "clean.db"), "nothing here");
  assert.deepEqual(filesHolding(work, ["needle"]), []);
  writeFileSync(join(work, "leak.db"), Buffer.concat([Buffer.from([0, 255, 1]), Buffer.from("needle"), Buffer.from([0])]));
  assert.deepEqual(filesHolding(work, ["needle"]), ["leak.db"]);
  ok("a secret in a file is found between other bytes");

  // A child that connects by fetch, as the runtime does, is written down with where it went.
  const file = join(work, "egress.log");
  const recorder = fileURLToPath(new URL("../desktop/smoke-egress.cjs", import.meta.url));
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `await fetch("${model.url}/models"); await fetch("http://nobody.invalid/").catch(() => {});`],
    { env: { ...process.env, BZ_EGRESS_LOG: file, NODE_OPTIONS: `--require "${recorder.replaceAll("\\", "/")}"` }, timeout: 20_000 });
  const went = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(went[0].loaded);
  assert.deepEqual(went.slice(1).map((w) => `${w.host}:${w.port}`), [`127.0.0.1:${model.port}`, "nobody.invalid:80"]);
  assert.deepEqual(went.slice(1).filter((w) => !isLoopback(w.host)).map((w) => w.host), ["nobody.invalid"]);
  ok("every connection a process makes is recorded, also one that fails");

  const ask = (key) => fetch(`${model.url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: `{"model":"m"}` }).then((r) => r.status);
  assert.deepEqual([await ask("the-right-key"), await ask("another")], [200, 401]);
  assert.deepEqual(model.asked.map((a) => a.keyOk), [true, false]);
  await fetch(`${cloud.url}/api/buzzy/sync/push`, { method: "POST" });
  assert.equal(cloud.pushes(), 1);
  ok("the practice AI knows a wrong key, and the practice cloud counts a push");

  assert.equal(processesWith("NO_SUCH_MARK_" + process.pid)?.length ?? 0, 0);
  ok("nothing is taken for a leftover process that isn't one");
} finally {
  await Promise.all([model.close(), cloud.close()]);
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
console.log(`\ndesktop smoke kit: ${done} passed`);
