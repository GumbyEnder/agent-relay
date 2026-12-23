// BZ025: enforce bounded file reads, backpressure, cancellation and error propagation.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { buildExportBundle } from "../src/lib/buzzy/portability";
import type { Sql } from "../src/lib/db";

const CHUNK = 256 * 1024;
const noise = randomBytes(CHUNK);
function fixture(total: number, failAt = Infinity) {
  let reads = 0;
  const sql = { query: async (statement: string, params: unknown[]) => {
    assert.equal(params[0], "stream-owner", "every query is scoped to the account");
    if (/substring\(body/.test(statement)) {
      reads++;
      if (reads === failAt) throw new Error("simulated file read failure");
      assert.ok(Number(params[3]) <= CHUNK, "each file read is capped");
      return [{ body: Buffer.from(noise.subarray(0, Math.min(CHUNK, total - Number(params[2]) + 1))) }];
    }
    assert.match(statement, /LIMIT \$\d+/, "every row query is paginated");
    if (/FROM buzzy_assets/.test(statement) && params[1] === "0") {
      assert.doesNotMatch(statement, /SELECT\s+(?:\*|body\b)/, "listing assets never fetches their bodies");
      return [{ id: "9007199254740993", filename: "large.bin", rel_path: "large.bin", body_bytes: total }];
    }
    return [];
  } } as unknown as Sql;
  return { sql, get reads() { return reads; } };
}
async function main() {
  // No archive-sized Buffer and no whole-file query: process a virtual 256 MiB
  // asset as if it came from SQL, discarding compressed chunks as a client reads.
  const large = fixture(256 * 1024 * 1024);
  const baseline = process.memoryUsage();
  let peak = 0;
  let bytes = 0;
  let tail = Buffer.alloc(0);
  const reader = (await buildExportBundle(large.sql, "stream-owner")).stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    tail = Buffer.concat([tail, value]).subarray(Math.max(0, tail.byteLength + value.byteLength - 512));
    const usage = process.memoryUsage();
    peak = Math.max(peak, usage.arrayBuffers + usage.heapUsed - baseline.arrayBuffers - baseline.heapUsed);
  }
  assert.equal(large.reads, 1024, "all 256 MiB was read in 256 KiB chunks");
  assert.ok(bytes > 250 * 1024 * 1024, "the incompressible archive was actually consumed");
  assert.ok(peak < 96 * 1024 * 1024, `bounded retained memory: ${peak} bytes for a 256 MiB file`);
  assert.ok(tail.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), "ZIP64 directory emitted");
  console.log(`PASS streaming: ${bytes} ZIP bytes consumed, ${large.reads} chunk queries, peak heap + array-buffer growth ${(peak / 1024 / 1024).toFixed(1)} MiB`);

  const slow = fixture(1024 * 1024 * 1024);
  const paused = (await buildExportBundle(slow.sql, "stream-owner")).stream.getReader();
  try {
    while (!slow.reads) await paused.read();
    await delay(200);
    assert.ok(slow.reads < 16, `slow consumer stops database prefetch: ${slow.reads} chunks`);
    const prefetched = slow.reads;
    await delay(200);
    assert.equal(slow.reads, prefetched, "paused consumer stops further file reads");
  } finally {
    await paused.cancel();
  }
  await delay(100);
  const stopped = slow.reads;
  await delay(100);
  assert.equal(slow.reads, stopped, "cancelling stops further database reads");
  console.log(`PASS backpressure/cancellation: stopped after ${stopped} file chunks of a virtual 1 GiB file`);

  const failing = fixture(CHUNK * 10, 2);
  await assert.rejects(new Response((await buildExportBundle(failing.sql, "stream-owner")).stream).arrayBuffer(), /simulated file read failure/);
  console.log("PASS source failure: download rejects instead of producing a valid incomplete ZIP");

  const broken = { query: async () => { throw Object.assign(new Error("database unavailable"), { code: "08006" }); } } as unknown as Sql;
  await assert.rejects(new Response((await buildExportBundle(broken, "stream-owner")).stream).arrayBuffer(), /database unavailable/);
  console.log("PASS database failure: export fails visibly");

  // Optional older-schema support must not mask an actual query failure.
  const optionalFailure = { query: async (statement: string) => {
    if (/FROM buzzy_hive_messages/.test(statement)) throw Object.assign(new Error("talk query failed"), { code: "08006" });
    return [];
  } } as unknown as Sql;
  await assert.rejects(new Response((await buildExportBundle(optionalFailure, "stream-owner")).stream).arrayBuffer(), /talk query failed/);
  console.log("PASS optional dataset failure: connection errors are never swallowed");

  let fallbackRead = false;
  const older = { query: async (statement: string) => {
    if (/LEFT JOIN buzzy_agent_colonies/.test(statement)) throw Object.assign(new Error("old schema"), { code: "42P01" });
    if (/FROM buzzy_agents\s+WHERE/.test(statement)) fallbackRead = true;
    return [];
  } } as unknown as Sql;
  await new Response((await buildExportBundle(older, "stream-owner")).stream).arrayBuffer();
  assert.ok(fallbackRead, "an older schema still exports agents without a colony column/table");
  console.log("PASS older-schema fallback: existing agent export remains available");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
