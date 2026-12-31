import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dist = readFileSync(new URL("../desktop/dist.mjs", import.meta.url), "utf8");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(readFileSync(new URL("../private.lock.json", import.meta.url), "utf8"));

const syncPos = dist.indexOf('"scripts/sync-private.mjs"');
const vitePos = dist.indexOf('"vite.js"');
assert.ok(syncPos !== -1, "dist.mjs must run scripts/sync-private.mjs");
assert.ok(vitePos !== -1 && syncPos < vitePos, "sync-private must run before vite build in dist.mjs");
assert.ok(
  dist.includes('...(requirePrivate ? ["--require-private"] : [])') &&
    dist.includes('"--check", "--require-private"'),
  "requirePrivate must sync and verify --require-private (fail closed on stubs)",
);
assert.ok(
  dist.includes('stage({ requirePrivate: mode === "all" })') &&
    dist.includes('process.env.BZ_REQUIRE_PRIVATE === "1"'),
  "release mode `all` and BZ_REQUIRE_PRIVATE=1 must require real private recipes",
);
assert.ok(pkg.scripts["test:ci"].includes("test-desktop-dist-private.mjs"), "test wired into test:ci");
assert.equal(typeof lock.commit, "string");
assert.equal(lock.commit.length, 40, "private.lock.json pins an exact 40-char commit");

console.log("desktop dist.mjs private-recipe sync guard: all checks passed");
