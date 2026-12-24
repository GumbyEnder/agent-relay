# The agents ask each other through BeeZilla

**Date:** 2026-12-24 · **Status:** implementation choice, easy to switch back · Changes one part of rule 8 of
[the screen rules](../BEEZILLA-SCREEN-RULES.md) (2026-11-30): that an agent may ask another of the person's
agents itself. Exchanges are still kept in their sessions, with both faces, and listed in the Hive.

**The choice:** one place everything passes. An agent that needs something from another agent asks BeeZilla,
who looks after all of them. She may ask any agent, as before. It keeps who knows what easy to follow, and it
is what the page about the Colony already said.

**What it means:**

1. An agent's turn is offered `ask_bzilla` and never `ask_agent`.
2. When the person's words are about another of their agents (they name it, or share a word with its job), the
   agent is told who that is, and to ask BeeZilla.
3. A direct ask that starts anyway is refused before any AI model is called, in words that point to BeeZilla.
4. BeeZilla asks any agent in her own conversation, when the person's words are about it.
5. Nothing else changed: one question and one answer, twice a turn at most, the same cost rules, and none of
   it in Lockdown.

**What it does not do: there is no relay.** Asked by an agent, BeeZilla answers from what she knows (who the
person's agents are and what they help with). She does not ask a second agent before she answers, and the agent
is told so, so that nobody says an agent was asked when it was not. For the other agent's own answer, the
person asks BeeZilla in her conversation, or opens that agent.

**To switch it back:** set `AGENT_TALK.onlyThroughBeezilla` to `false` in `src/lib/buzzy/agentTalk.ts`. The
offer, the prompt, the refusals and the probe follow it; both settings are tested. Change the first check of
`scripts/test-sweep-through-beezilla.ts` (it says which way BeeZilla comes) and this page with it.

**Checks:** `scripts/test-sweep-through-beezilla.ts`, `scripts/test-agent-talk.ts`,
`scripts/test-tool-registry.ts` and `scripts/probe-agent-talk.mjs`.
