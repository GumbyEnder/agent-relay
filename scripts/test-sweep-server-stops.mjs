#!/usr/bin/env node
/**
 * The built app ends when it is told to. BeeZilla works by itself in the background (advocate.plugin.ts), and that kept
 * a server alive for good after SIGTERM: every deploy would have left the old one running until it was killed, and a
 * test machine would have filled up with them. With and without CI set, because then somebody else answers the signal.
 *
 *   NODE_ENV=production npm run build && node scripts/test-sweep-server-stops.mjs        (about ten seconds)
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
if (!existsSync(join(ROOT, ".output/server/index.mjs"))) { console.log("skipped: there is no build here (npm run build)"); process.exit(0); }
for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) copyFileSync(join(ROOT, "node_modules/@electric-sql/pglite/dist", f), join(ROOT, ".output/server/_libs", f));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
/** Longer than the five seconds open connections get, and the ten an idle one to the database has. */
const SECONDS = 25;

async function ends(name, more) {
  const port = await freePort(), tmp = mkdtempSync(join(tmpdir(), "bz-stops-"));
  const { CI: _ci, TEST: _test, DATABASE_URL: _db, ...env } = process.env;
  const app = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd: ROOT, stdio: "ignore",
    env: { ...env, NODE_ENV: "production", PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1", BETTER_AUTH_URL: `http://127.0.0.1:${port}`, BETTER_AUTH_SECRET: "test-sweep-server-stops-secret-of-32-and-more", AGENT_RELAY_MAIL_LOG_DIR: tmp, BZ_ADVOCATE_EVERY_SECONDS: "1", ...more },
  });
  try {
    const over = new Promise((r) => app.once("exit", r));
    for (let i = 0; ; i += 1) {
      if (await fetch(`http://127.0.0.1:${port}/api/agent/health`).then((r) => r.ok, () => false)) break;
      if (app.exitCode !== null || i > 240) { console.error(`FAIL ${name}: the app did not start`); return false; }
      await new Promise((r) => setTimeout(r, 250));
    }
    // Long enough for BeeZilla to have begun its rounds.
    await new Promise((r) => setTimeout(r, 2500));
    const at = Date.now();
    app.kill("SIGTERM");
    const ended = await Promise.race([over.then(() => true), new Promise((r) => setTimeout(() => r(false), SECONDS * 1000))]);
    if (ended) console.log(`ok   ${name}: it ended after ${((Date.now() - at) / 1000).toFixed(1)} seconds`);
    else console.error(`FAIL ${name}: still there ${SECONDS} seconds after SIGTERM`);
    return ended;
  } finally { app.kill("SIGKILL"); rmSync(tmp, { recursive: true, force: true }); }
}
const all = await Promise.all([ends("as on the website", {}), ends("with CI set", { CI: "true" })]);
console.log(all.every(Boolean) ? "\nall passed" : "\nfailed");
process.exit(all.every(Boolean) ? 0 : 1);
