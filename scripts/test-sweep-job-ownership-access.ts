import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { jobAccess } from "../src/lib/buzzy/jobAccess";
import type { Sql } from "../src/lib/db";

async function main() {
  const db = new PGlite();
  try {
    await db.exec("CREATE TABLE buzzy_jobs (id text PRIMARY KEY, user_id text NOT NULL, status text)");
    await db.query("INSERT INTO buzzy_jobs (id, user_id, status) VALUES ($1, $2, $3), ($4, $5, $6)", ["alice-job", "alice", "Paused", "bob-job", "bob", "Cancelled"]);
    const sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
      let text = parts[0];
      for (let i = 0; i < values.length; i++) text += `$${i + 1}${parts[i + 1]}`;
      return (await db.query(text, values)).rows;
    }) as Sql;
    assert.equal(await jobAccess(sql, "alice-job", "alice"), "own");
    assert.equal(await jobAccess(sql, "bob-job", "alice"), "foreign");
    assert.equal(await jobAccess(sql, "missing-job", "alice"), "none");
    assert.equal(await jobAccess(sql, "alice-job", "bob"), "foreign");
    console.log("job access: own, foreign, and missing passed");
  } finally {
    await db.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
