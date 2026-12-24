import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("public/buzzy/library.html", "utf8");
assert.ok(source.includes("!i.jobId || (i.jobId && companyJobs.has(i.jobId))"));
