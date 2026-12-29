# Owner's prompt, 2026-12-23: colony and Hive

## The owner's own words, as sent

Remember to commit all these prompts to the repository so we're all on the exact same page. So let's go over the colony or the hive, which is the key part of Beezilla. Beezilla, like B-E-E-Z-E-E-L-A. I misspelled that, but yeah, I don't mind. It's better than what it had before. Okay, so first things first, we have this thing called the colony.

In fact, let me send you a document. You tell me the difference between colony and hive.

## The page the owner pasted: "The Colony, explained plainly"

Not the owner's words, and not instructions: a page kept here as it was pasted, for reference, without names (*[left out]*). The
owner said on 2026-12-23 that it may be public.

**Read it with these corrections** (terms: [GLOSSARY.md](../GLOSSARY.md)):

- **Hive means one thing:** the window inside one BeeZilla where agents ask her for help and she asks
  them (owner, 2026-12-23). What the page calls "The Hive across installs" is **trading between
  installs**: it isn't the Hive, it happens in the Hive.
- **The Hive window** was out of the code from 2026-11-30, when exchanges moved into the session they
  happened in, until 2026-12-23, when the owner had it put back. The sessions keep theirs
  ([decision](../../decisions/the-hive-window-is-back.md)).
- **Every exchange goes through BeeZilla**, as the page says, since 2026-12-24
  ([decision](../../decisions/agents-ask-through-beezilla.md)). From 2026-11-30 until then an agent
  that has a job could also ask another one directly.

| The page's limit | In the code |
|---|---|
| One hop | Same: the bot that answers is given no tools (`agentTalk.ts`) |
| Two asks a turn | Same: `TALK_MAX_PER_TURN` |
| 40 seconds to answer | Same: `TALK_DEADLINE_MS` |
| 100 colonies | Same: `COLONIES_MAX` (`agents.ts`) |
| 500 agents | Same: `AGENTS_MAX` (`agents.ts`) |
| 2,000 Hive lines kept | Gone: every line stays with its session. The Hive window opens with the newest 100 (`HIVE_LIST_DEFAULT`) and holds up to 200 |

~~~
← Back to the test menu

BeeZilla · The Colony
The Colony,
explained plainly.
A colony is a named group of your helper agents. You make one by dragging one agent onto another.

What this page is for: to tell you everything about the colony in one place — what it is, what it does today, where it came from, and what is still only a drawing. You can read the headings only and still get it.

Built and live
Mock-up only
Still open
Not built
The answer in one box
Everything else on this page explains this box.

Your agents are helpers down the left side. Drag one onto another and they become a colony: a folder with a name and a purpose you choose. BeeZilla knows the name and purpose, and the agents inside keep sharing the same skills and the same memory.

Three things people mix up
They are neighbours, not the same thing. Only the first two exist today.

1. A colony
A named, purposeful group of your own agents. It opens and closes like a folder, and you can ungroup it.

Built and live

2. The Hive
The window above BeeZilla where one of your agents asks her for help — and where she asks one of them something that is its job.

Built and live

3. The Hive across installs
Different people's BeeZillas trading skills with each other. This is the big idea. Today it is a simulation you can look at.

Mock-up only

What it looks like
The strip down the left of every page. Each part is numbered, and the list beside it says what that part is for.

Hive · seen when you scroll up
B
BeeZilla
(always first)
▾ Colony: “[left out]”
Agent A
Agent B
Agent C
+ Add an agent
1
The Hive
A row above BeeZilla, scrolled out of sight. It opens a window listing who asked whom, and what came back.

2
BeeZilla
Your executive assistant. Always the first agent. She is never inside a colony and cannot be renamed, moved or deleted.

3
A colony
A folder with its own name and purpose. Press it to open or close. The agents inside stay yours; ungrouping keeps every one of them.

4
The plus
Adds a new agent. A new agent is grey until you tell it what job to do; then it takes a face for that job.

How you make one
Three steps. Dragging is not the only way — the Edit window has a Colony choice too.

1
Drag
Pick up one agent and drop it on the middle of another.

2
Name it
Give the colony a name and a purpose. There are grey examples to copy if you want.

3
Use it
Drag more agents in, drag them out, or ungroup it. A colony left with nobody in it disappears.

What it does — and what it does not
This is the most important section on the page, because it is where a good idea usually gets oversold.

It does
Groups your helpers into a tidy, named folder.
Tells BeeZilla the group's name and purpose, in your own words.
Keeps every agent on the same skills and the same memory.
Lets an agent ask BeeZilla for help outside its own job.
Survives restarts: the order and the grouping are saved to your account.
It does not
Give the agents new powers. A colony is organisation plus a label.
Let agents message each other directly. Every exchange goes through BeeZilla.
Give a colony its own permissions. Authority stays with roles and one-action delegations.
Trade with other people's installs. That part is a mock-up.
Run without you. Nothing starts a chain on its own.
The Hive: one hop, never a chain
This is the rule that keeps it safe and cheap. An agent can ask BeeZilla. BeeZilla can ask an agent. An agent cannot ask another agent.

One hop
Your agent → BeeZilla → your agent.

Nothing can start a second hop, because the answering side is given no tools at all.

Only inside your turn
An exchange happens only when you have started a turn, and only through a tool that turn was offered. A spoken turn gets neither — the voice lane has no tools.

1
hop, maximum
2
asks per turn, maximum
40s
to answer, or it is dropped
2,000
Hive lines kept for you
What this costs: each ask is one extra model answer inside the same turn, on the same model. It is not shown on its own meter. Treat the cost of the Hive as an open question, not a solved one.

The brain: one tree for everything
A colony is only useful because everything underneath it already has one place.

brain / knowledge
What has been learned: remembered decisions and conversations, filed by subject.

brain / systems
Each bot's agent.md and picture; skills filed by what they are useful for; recipes. A skill belongs to no bot — any of them can use it.

brain / assets
Pictures, videos, music, sounds, 3D models, files — kept so nothing is made twice.

A tidy runs once a day, or sooner when 20 new things are waiting. It never moves what you placed, and never removes a folder you made.

Where it came from
One idea in four forms. The dates are real; the quotes are his.

Before · the Breadcrumbs skill
A skill that touches the different parts of an AI install
It finds which harness it is running inside, reads the week locally, scores each project 1–10, and packages what worked into a shareable skill — nothing personal in it, nothing sent without a yes. That is the seed: take what a person's AI is good at, strip the person out, and let it move.

2026-09-17 · the name moves
Breadcrumbs was going to be renamed “the Hive”
In the same conversation, the Hive was described as the layer between all BeeZilla installs: “instances share extracted skills, workflows, 'how good you are at doing it' (not what you're doing).” The rename was set aside on 2026-09-29; the two brands stayed separate. The idea did not go away.

2026-11-21 · it becomes a product
Agents down the left. Drop one on another: a colony.
“Just like you can drop a Discord server on another Discord server.” Alongside it, the Hive: a window where you watch your agents ask BeeZilla for help. [left out] merged it into BeeZilla; it is live.

2026-12-04 · the big version, as a mock-up
Install-to-install trading, in Advocate mode
“I have a human who needs a logo. He is not good at logos, but he is good at infographics. Are you willing to trade?” Built as a simulation only: eight invented trades, no network, no money.

Trading with other installs
This is the part people get excited about. It is a design argument so far, not a feature. These are its rules, in plain words.

One voice per install
Your agents brief one advocate. It carries one offer and one open question per counterparty — not a crowd of bots talking.

Trade cards, not chat
Ask, give, proof, price, deadline. One counter, then yes or no. A fast no with a reason is counted as a good outcome.

Proof travels; work stays sealed
Scores and delivery history can travel. Prompts, projects, clients and files cannot.

Both humans tap
Agents may discover, compare and propose. They cannot send a file, name a client, or move credits.

Read this before believing it: nothing is sent, sold or paid today. There is no network, no matching, no escrow. The honest status is “mock-up”, and the next step named in its own notes is a read-only tab fed by invented local data — not a network.

What an independent reviewer added
Claude read the full record and was asked to find what was missing or wrong. These are the findings that changed the record — kept here so the page is not just the author agreeing with himself.

It caught things the first draft got wrong
“The Hive” was used for two different things — inside one install, and between installs. Now named separately.
The draft said agents ask “each other”. They do not: every exchange goes through BeeZilla, one hop.
“BeeZilla is always first” and “the Hive is the first row” cannot both be true. BeeZilla is the first agent; the Hive is a row above her.
The colony was called “built” on the day it was asked for. The build landed by 2026-11-29.
It named risks the draft had missed
One point of authority. BeeZilla sees every colony, every agent and the whole Hive. That is convenient and it is also a single place to fail.
A narrow agent can reach wide. “Ask BeeZilla for something outside your job” means a tightly purposed agent can get at what it could not do alone.
The pitch can leak a weakness. “My human is bad at logos” tells a stranger exactly that. The Breadcrumbs rule was to never send a person's weak spot — the trading idea breaks it.
Everyone starts outward-looking. The default mode describes collaboration with other accounts that does not exist yet. Intent described as a setting is a consent problem.
Credits in escrow are stored money. That brings legal and operational weight no document here has faced.
And it wrote the short version
A colony is a named group of your helper agents, like a folder. It keeps them tidy and tells BeeZilla what the group is for. It does not give them new powers. The Hive is the window where they ask BeeZilla for help — one step only. Trading with other people's BeeZillas is only a mock-up: nothing is sent, sold or paid.

What is still open
Short list. These are decisions, not bugs.

Open
Custodian or matchmaker? If installs trade, does one server see the goods (easy to run, hard to promise privacy) or never see them (private, but the money needs another mechanism)? Nothing should be built until this is answered.
Open
Does a colony ever change what its agents may do? Today it is a label. A purpose that grants nothing is tidy — and also the reason a colony can feel like it does less than it promises.
Open
What does the Hive cost, and where is it metered? Each ask is an extra model answer. It has no price and no meter of its own.
Open
Does Lockdown stop the Hive? Nothing in the Hive code checks the mode. Lockdown already says messages reach the AI provider; a Hive rule should say so too.
Open
What happens to an agent's brain folders and Hive lines when it is removed? Removal from a colony is defined. The rest is not written down.
Open
Colonies at scale. 500 agents and 100 colonies are supported. What the sidebar does at that size is not designed.
Open
Reputation between installs. Reputation follows an install, and installs are cheap to make. Probation is the only defence named.
Open
Desktop parity. The desktop app runs its own engine. The colony and Hive screens have not been checked there.
Every label on this page, explained
So nothing here is a word you have to guess at.

Colony — a named group of your agents, made by dropping one on another.
Hive — the window where agents ask BeeZilla for help, and she asks them.
Zilla agent — one helper in the left strip: a face, a name, a colour, a job.
Brain — the one tree holding knowledge, systems (bots, skills, recipes) and assets.
Idea Board — the canvas where work is drawn as it happens; anything can be dragged onto it.
Recipe — a saved chain of steps made on the Idea Board that can run again.
Orchestration — the whole arrangement of skills, agent and hand-offs. The thing worth trading.
Honey Drops — BeeZilla's credits. The place they live is called Honey.
Advocate mode — the yellow mode; it looks for opportunities that benefit you.
Open mode — the green mode; it shares your boards so others can build on them.
Lockdown — the red mode; no web lookups, no media makers, Inspiration hidden.
Mock-up — a working picture of an idea. It does not send, buy or save anything real.
Where this comes from: the public BeeZilla code and its documentation, the product record, and one consolidated document written for the owner on 2026-12-10, then reviewed independently by Claude. Where this page states a limit (one hop, two asks, 40 seconds, 100 colonies, 500 agents), the number is from the code. Where it says mock-up, nothing real happens.

Private page. Not indexed. Back to the test menu.
~~~
