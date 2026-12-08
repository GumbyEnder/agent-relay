/**
 * The Scheduled tab (owner, 2026-12-08): "scheduled tasks. Should be one of the things in the Bizilla
 * menu list next to history and inspiration … see all of the things that are recurring that happen
 * for the current bot that you have selected … switch bots right then and there … from Code Monkey,
 * it's recurring instead of from Bizilla."
 *
 *   - migration 0091: a scheduled job knows its bot (agent_id; none = BeeZilla), on the real
 *     migrations (PGlite);
 *   - the store keeps it, the Talk tool sets it from the turn's agent, the list returns it;
 *   - BeeZilla's own id is never stored (it is "none"), and an id that is not an id is not kept;
 *   - the route keeps only an agent the person owns; the page has the tab next to History, the
 *     bots row, All bots, and follows the bot picked on the left.
 *
 *   npx tsx scripts/test-scheduled-tab.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import { createScheduledJob, listScheduledJobs, scheduleAgentId } from "../src/lib/buzzy/scheduled";
import { manageSchedule } from "../src/lib/buzzy/scheduleJob";

let pass = 0;
let fail = 0;
const check = (name: string, cond: unknown, detail = "") => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`); }
};
const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

async function main() {
  console.log("Whose job it is");
  check("BeeZilla's own id is kept as none", scheduleAgentId("bzilla") === null && scheduleAgentId("") === null && scheduleAgentId(undefined) === null);
  check("an agent's id is kept", scheduleAgentId("ag_monkey01") === "ag_monkey01");
  check("something that is not an id is not kept", scheduleAgentId("x'; drop table") === null && scheduleAgentId("a".repeat(65)) === null);

  const sql = await getSql();
  const cols = (await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'buzzy_scheduled_jobs'`) as Array<{ column_name: string }>;
  check("migration 0091 gives a scheduled job its bot", cols.some((c) => c.column_name === "agent_id"), JSON.stringify(cols.map((c) => c.column_name)));

  const user = "sched-tab-" + Date.now().toString(36);
  const mine = await createScheduledJob(sql, user, { name: "Weekly code check", prompt: "Look over the repo and list what broke", cadence: "weekly", agentId: "ag_monkey01" });
  const bz = await createScheduledJob(sql, user, { name: "Monday plan", prompt: "Plan my week", cadence: "weekly" });
  const named = await createScheduledJob(sql, user, { name: "Daily notes", prompt: "Sum up the day", cadence: "daily", agentId: "bzilla" });
  check("the store makes all three", mine.ok && bz.ok && named.ok);
  const listed = await listScheduledJobs(sql, user);
  const by = (n: string) => listed.find((r) => r.name === n);
  check("the list says whose each one is", by("Weekly code check")?.agent_id === "ag_monkey01" && by("Monday plan")?.agent_id == null && by("Daily notes")?.agent_id == null,
    JSON.stringify(listed.map((r) => [r.name, r.agent_id])));

  const told = await manageSchedule(sql, user, { action: "create", name: "Friday tidy", prompt: "Tidy the board", cadence: "weekly" }, { agentId: "ag_bunny02" });
  check("a job set up in a turn with an agent is that agent's", told.ok && (await listScheduledJobs(sql, user)).find((r) => r.name === "Friday tidy")?.agent_id === "ag_bunny02");

  console.log("The turn, the route and the page");
  const server = src("src/lib/buzzy/server.ts");
  check("the Talk tool is given the turn's agent", /manageSchedule\([\s\S]{0,900}agentId: req\.agent\?\.id \?\? null/.test(server));
  const routes = src("src/lib/buzzy/chat.nitro.ts");
  check("the route keeps only an agent the person owns", /const wantAgent = scheduleAgentId\(body\.agentId\);\s*const agentId = wantAgent && \(await ownsAgent\(sql, user\.id, wantAgent\)\) \? wantAgent : null;/.test(routes));
  const talk = src("public/buzzy/talk.html");
  check("the Scheduled tab sits right after History", /data-tab="history"[^\n]*\n\s*<button[^>]*data-tab="scheduled"[^>]*>Scheduled<\/button>/.test(talk));
  const browse = src("public/buzzy/browse.js");
  check("the tab lists the bots, with All bots, as a choice of one", /scheduled: function \(\)/.test(browse) && /role="radiogroup" aria-label="Whose scheduled tasks"/.test(browse) && /name: "All bots"/.test(browse));
  check("a job with no bot, or a bot that was removed, is BeeZilla's", /return job\.agent_id && bots\.some\(function \(b\) \{ return b\.id === job\.agent_id; \}\) \? job\.agent_id : "bzilla";/.test(browse));
  check("it follows the bot picked on the left", /window\.addEventListener\("bz:agent"/.test(browse) && /new CustomEvent\("bz:agent"/.test(src("public/buzzy/agents.js")));
  check("deleting stays in the Planner, which asks first", !/method: "DELETE"/.test(browse.slice(browse.indexOf("scheduled: function"), browse.indexOf("scheduled: function") + 9000)));

  console.log(`\nscheduled tab: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
