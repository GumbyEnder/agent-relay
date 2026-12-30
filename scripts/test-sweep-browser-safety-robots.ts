import assert from "node:assert/strict";
import { robotsVerdict } from "../src/lib/buzzy/webpage";
let calls = 0;
const stub = async (url: string) => {
  calls++;
  assert.equal(url, "https://example.test/robots.txt");
  return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
};
assert.equal(await robotsVerdict("https://example.test/page", stub), "unknown");
assert.equal(calls, 1);
