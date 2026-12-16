# Scheduled is a tab, per bot, with the bots switchable right there

**Date:** 2026-12-08 · **Status:** decided

**Owner's words:** "If I didn't already mention it, scheduled tasks. Should be one of the things in
the Bizilla menu list next to history and inspiration and all that stuff. Should be one of those
tabs. And you should be able to see all of the things that are recurring that happen for the current
bot that you have selected. It should allow you, the same way you can switch through your history, to
switch bots right then and there to see the different ones, in case you want to see, from Code
Monkey, it's recurring instead of from Bizilla."

**Decisions:**

1. **A tab, "Scheduled", right after History** in Talk's row of places. It lists the Planner's jobs
   (`buzzy_scheduled_jobs`, the only things in BeeZilla that repeat), in the Planner's own words:
   how often, when it runs next in the job's own zone, what it does, how its last run went.
2. **Each job knows its bot** (migration 0091, `agent_id`; none = BeeZilla). A job set up in a Talk
   turn belongs to the agent that turn is with; the route keeps an agent only if the person owns it.
   Jobs made before this read as BeeZilla's: no bot is invented for them.
3. **A row of bots with their faces, plus All bots,** switches whose jobs show, right there, with a
   count on each. The tab opens on the bot picked on the left and follows it when another is picked
   there (agents.js `bz:agent`).
4. **Pause and Turn back on work in the tab** (reversible). Deleting stays in the Planner, which asks
   first; "Open the Planner" is in the tab's heading.
5. On a 390px phone the row of places takes no extra line (measured: 6 lines with the tab and
   without it).
