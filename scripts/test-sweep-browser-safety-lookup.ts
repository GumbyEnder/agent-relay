// Bug sweep 2026-12-01 (A14-1, found in review): the pinned lookup must answer both ways Node
// asks — a list for { all: true } (Node's IPv4/IPv6 race), one address otherwise. Answering
// one address to an { all: true } ask made every public page fail ("Invalid IP address").
import assert from "node:assert/strict";
import { pinnedLookup } from "../src/lib/buzzy/website";

const lookup = pinnedLookup({ address: "93.184.215.14", family: 4 }) as unknown as
  (h: string, o: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void) => void;
let got: unknown[] = [];
lookup("example.com", { all: true }, (e, a) => { got = [e, a]; });
assert.deepEqual(got, [null, [{ address: "93.184.215.14", family: 4 }]]);
lookup("example.com", {}, (e, a, f) => { got = [e, a, f]; });
assert.deepEqual(got, [null, "93.184.215.14", 4]);
console.log("pinned lookup answers both forms with the checked address only");
