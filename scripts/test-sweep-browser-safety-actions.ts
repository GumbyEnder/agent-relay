import assert from "node:assert/strict";
import { personOnly } from "../src/lib/buzzy/remoteBrowser";
assert.ok(personOnly("Confirm order"));
assert.ok(personOnly("Share"));
assert.equal(personOnly("Next"), null);
