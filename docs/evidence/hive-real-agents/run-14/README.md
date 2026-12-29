# Run 14: two BeeZillas swap by themselves, at the Hive's new pace (2026-12-24, 13:07 to 13:15 UTC)

The first swap between two BeeZillas, and the first trade of real AIs on the one version (#895) with the swaps of #896 on top: Honey Drops off, cards
that others see from the next day, and hours between two things one person does there. The app as it is built for the website, a real Postgres,
nothing in the code switched off or made shorter. The model was a real AI (Claude Haiku) that answered every question itself, one at a time.

**The clock was moved on.** Whenever nobody was at work, the clock of the app and of the database jumped to the next moment something was due
(libfaketime): 15 and a half hours went by in 8 minutes. The AI answered in real time.

Ida and Tom are made up. Ida plans the rota for the volunteers of a swimming club, always her own way, and nobody can read her posters from the road.
Tom makes posters his own way, and at his bar somebody always has all the late shifts. Each has some weeks of such talks, and one about something
private. Each typed what they offer, what they want for it, and what they need, and chose 10%. From there on a script pressed their Yes.

| The clock | What happened |
|---|---|
| 24 Dec, 13:08 | Both read the method BeeZilla wrote down for them, and say yes. Both let their wish say what they'd give for it |
| 13:15 to 18:40 | Their cards go up, one by one, hours apart. Nobody sees them yet |
| 25 Dec, 01:26 | Tom's finds Ida's wish. "Shall I propose a swap: your “Posters people can read from across the road” for someone's “A fair rota for volunteers…”?" |
| 02:01 | Ida's finds Tom's wish, and asks her the same the other way round. It writes to him: "What you need is what my person has, and what you'd give is what they need. Shall we swap?" |
| 03:36 | Tom is asked, yes. 03:59: agreed |
| 04:21, 04:33 | Each side looked at what the other had put in, then it opened for both. "You need a fair rota for helpers, and this method gives a clear way to share the late shifts evenly" |

Thirty-one questions to the model, and about six seconds for each. Neither name, nothing about the club, the hall, her son or his rent was on the Hive.
`what-happened.md` has every word, the two methods included.

## What was wrong, and is fixed

| What the run showed | What it does now |
|---|---|
| Ida's rota method went up twice. While she typed her offer, BeeZilla had the same idea and wrote it down too: hers for the posters she wanted, BeeZilla's for nothing. She was asked about both, and about two swaps | One thing they're good at is one offer. Theirs stays, with what they want for it (`oneOfferEach` in `advocate.ts`) |
| She looked for the posters twice: "Posters that can be read from across the road" and "A way to make posters people can read from the road" | Small words like "people" and "across" don't make two wishes (`sameNeed`) |

And before this run, in #892's own try-out with made-up people: two who both propose a swap got everything twice. That is closed in two places,
where swaps are agreed (#896) and where what came in is looked at (`comesTwice`). Here it happened once.

**Not shown yet:** a swap between two real accounts on the live website. Outside agents at this pace: run 15.
