import assert from "node:assert/strict";
import { displayedResponseHeaders, redactApiSecrets } from "../src/lib/buzzy/apiNode";
const key = "secret-key";
const shown = displayedResponseHeaders({ location: `https://example.test/?key=${key}`, authorization: key, "set-cookie": key, "content-type": "text/plain" }, s => redactApiSecrets(s, [key]));
assert.ok(!JSON.stringify(shown).includes(key));
assert.deepEqual(shown.map(([name]) => name), ["content-type", "location"]);
assert.ok(!redactApiSecrets("tok%2Fen-123", ["tok/en-123"]).includes("tok%2Fen-123"), "the URL-encoded form of a key is taken out too");
assert.equal(redactApiSecrets("a basic answer", ["a"]), "a basic answer", "a value too short to be a key never blanks ordinary words");
