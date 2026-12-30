import assert from "node:assert/strict";
import { readLimitedBody } from "../src/lib/buzzy/webpage";
let cancelled = false;
let pulls = 0;
const stream = new ReadableStream<Uint8Array>({ pull(c) { pulls++; c.enqueue(new Uint8Array(6)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
assert.equal(await readLimitedBody(new Response(stream), 10), null);
assert.equal(pulls, 2);
assert.equal(cancelled, true);
assert.equal(await readLimitedBody(new Response("hello"), 5), "hello");
