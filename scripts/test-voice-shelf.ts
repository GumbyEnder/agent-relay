#!/usr/bin/env tsx
/**
 * The words of a count outlive a restart (src/lib/buzzy/voiceShelf.ts, migrations/0106), on a real database.
 * What is taken from the shelf, and when, is in scripts/test-on-the-beat.ts.
 *
 *   npx tsx scripts/test-voice-shelf.ts
 */
import assert from "node:assert/strict";

// It fills the shelf up, so never a real one: db.ts takes the database in memory when no address is set.
delete process.env.DATABASE_URL;
const { voiceShelf } = await import("../src/lib/buzzy/voiceShelf");
const { dbSource, getSql } = await import("../src/lib/db");
assert.equal(dbSource, "pglite");

const key = "model|alloy|in two three four", pcm = Int16Array.from({ length: 24_001 }, (_, i) => ((i * 7919) % 65536) - 32768);
assert.equal(await voiceShelf.get(key), null);
// A piece of a bigger buffer, as a take can be.
await voiceShelf.put(key, { pcm: pcm.subarray(1), words: "In, two, three, four." });
assert.deepEqual(await voiceShelf.get(key), { pcm: pcm.slice(1), words: "In, two, three, four." });
console.log("PASS what was put on the shelf comes back, to the last sample");

await voiceShelf.put(key, { pcm, words: "in two three four" });
assert.deepEqual(await voiceShelf.get(key), { pcm, words: "in two three four" });
console.log("PASS a better take replaces the old one");

const sql = await getSql();
await sql`INSERT INTO buzzy_voice_takes (key, words, pcm) SELECT 'filler ' || n, '', ''::bytea FROM generate_series(1, 119) n`;
await voiceShelf.put("one too many", { pcm, words: "x" });
assert.equal(await voiceShelf.get("one too many"), null);
await voiceShelf.put(key, { pcm: pcm.slice(0, 9), words: "in" });
assert.equal((await voiceShelf.get(key))!.pcm.length, 9);
console.log("PASS a full shelf takes nothing new, and what is on it can still be replaced");

await voiceShelf.put(key, { pcm: new Int16Array(11 * 24_000), words: "in, and ten seconds of silence" });
assert.equal((await voiceShelf.get(key))!.words, "in");
console.log("PASS a take with a long silence in it stays in memory only");
process.exit(0);
