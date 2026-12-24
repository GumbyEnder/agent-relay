# The Hive window is back, above the Zillas

**Date:** 2026-12-23 · **Status:** decided · Supersedes one part of the 2026-11-30 decision
(rule 8 of [the screen rules](../BEEZILLA-SCREEN-RULES.md)): that there is no Hive row and no Hive
window. The rest of it stands: exchanges between bots are kept in their sessions, with both faces.

**Why:** exchanges kept only in their sessions can't be looked over in one place. So the window, taken out on
2026-11-30, returns above the agents, near at hand without taking room from them. Its logo is to be
replaced by a designed one. The window is the agents' own; trading with other people's BeeZillas is one of the
things done in the Hive, on a page of its own.

**Decisions:**

1. **The Hive is the first row of the strip, above BeeZilla**, and out of sight until you scroll up.
   BeeZilla is still the first agent: nothing can be dragged above her.
2. **A piece of it always shows** at the top of the strip whenever the row itself does not. Pressing
   the piece or the row opens the window. On a phone the piece is in the agents drawer.
3. **The window lists every exchange from every session**, newest at the bottom, and keeps up while it
   is open. It sits where an agent's panel sits (the whole screen on a phone). Only its X, Esc or
   another side panel closes it, never a press outside.
4. **It only shows.** Nothing can be written to it from a page, and it does not decide which bots may
   ask which: it shows whoever asked whom.
5. **The sessions are left as they are.** The Hive reads the same lines; it does not move them.
6. **The logo is a stand-in:** three honeycomb cells, one line in the code (`ICON_HIVE`).
7. **Trading between installs isn't the Hive. It happens in the Hive.** The window has a way to that page
   (`/buzzy/hive`), with the number of things that wait for an answer.
8. **In Lockdown nothing goes to the Hive, and nothing comes from it.** The agents don't ask each other
   or BeeZilla, and she doesn't ask them: they are never offered it, a question that starts anyway is
   refused before any AI model is called, and nothing is kept, also when Lockdown is switched on while
   one is answering. The window says in one line that Lockdown is on and shows nothing else. What was
   there before shows again when Lockdown is off. BeeZilla can still make a new agent.

**In the code:** `public/buzzy/agents.js` and `agents.css` (row, piece, window), `listHive` in
`src/lib/buzzy/agentTalk.ts`, `GET /api/buzzy/agents/talk` in `chat.nitro.ts`. No migration: the table
(`buzzy_hive_messages`, 0083) never went away.

**Checks:** `scripts/test-agent-talk.ts` (what the Hive lists, to whom, and
Lockdown), `scripts/test-tool-registry.ts` (the asking tools are withheld in Lockdown) and
`scripts/probe-agent-talk.mjs` (the real strip in a browser, on a desktop and at 390 and 320 wide).
