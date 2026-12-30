import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createJiti } from 'jiti';
const { dueScheduledJobs, markScheduledRun } = await createJiti(import.meta.url).import(process.env.FLOWS_SCHEDULED_MODULE || '../src/lib/buzzy/scheduled.ts');
const db = new PGlite();
await db.exec(`CREATE TABLE buzzy_scheduled_jobs (id text, user_id text, company_id text, name text, prompt text, cadence text, enabled boolean, next_run_at timestamptz, updated_at timestamptz, last_result text, day_of_week smallint, day_of_month smallint, at_minute smallint, time_zone text, graph_id text); INSERT INTO buzzy_scheduled_jobs SELECT c, 'u', null, c, 'work', c, true, '2020-01-01', '2020-01-01', null FROM unnest(ARRAY['daily','weekly','monthly']) AS c;`);
const sql = (strings, ...values) => db.query(strings.reduce((out, part, i) => out + part + (i < values.length ? '$' + (i + 1) : ''), '').replaceAll('now()', "TIMESTAMPTZ '2020-01-02 00:00:00+00'"), values).then(r => r.rows);
const jobs = await dueScheduledJobs(sql);
assert.equal(jobs.length, 3);
for (const job of jobs) {
  assert.equal(job.cadence, job.id);
  for (const outcome of ['success', 'failure']) {
    await markScheduledRun(sql, job, outcome);
    const rows = await db.query("SELECT extract(epoch from next_run_at - TIMESTAMPTZ '2020-01-02 00:00:00+00') / 86400 AS days, last_result FROM buzzy_scheduled_jobs WHERE id = $1", [job.id]);
    assert.equal(Number(rows.rows[0].days), {daily:1,weekly:7,monthly:30}[job.id]);
    assert.equal(rows.rows[0].last_result, outcome);
  }
}
await db.close();
