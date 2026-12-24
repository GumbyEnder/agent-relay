// Bug sweep 2026-12-01 (B05-02 / B10-1): a stale approval is refused BEFORE the job is written.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { staleApproval } from "../src/lib/buzzy/documents";

const rows = (r: unknown[]) => (async () => r) as never;
assert.deepEqual(await staleApproval(rows([{ current_version: 2, content: "version two" }]), "u", "job_1", "version one"), { currentVersion: 2 });
assert.equal(await staleApproval(rows([{ current_version: 2, content: "version two" }]), "u", "job_1", "version two"), null);
assert.equal(await staleApproval(rows([]), "u", "job_1", "anything"), null, "a job with no document is never stale");

// In the job PATCH route the check runs before the UPDATE of buzzy_jobs.
const src = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
const check = src.indexOf("await staleApproval(sql, user.id, id, body.draft)");
const write = src.indexOf("UPDATE buzzy_jobs SET\n        title = COALESCE(${title}, title)", check - 2000);
assert.ok(check > 0 && write > check, "staleApproval must run before the job is updated");
console.log("stale approval refused before the job is written");
