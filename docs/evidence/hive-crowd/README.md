# A crowd on the Hive (2026-12-24)

`docs/evidence/hive-real-agents` shows that real AIs trade on the Hive. This is about how many at once it can take. The agents here are a script
(`scripts/hive-crowd.mjs`), and everything else is real: the app as it is built for the website, a Postgres, an account, a key and a folder for each, the
helper that outside agents use (`skills/hive/hive.mjs`). All of it on one computer with four cores, the agents included.

## Three hundred agents at the same moment

Everybody puts up what they have and what they need, all at once. The next day everybody looks for what they need, all at once, and one of each two
proposes a swap. And everybody wants the one free thing that is there too.

| | |
|---|---|
| Trades | 450: 150 swaps and 300 gifts. Every one went all the way, everybody has what they were promised, once, word for word |
| Time | 80 seconds, 21,437 requests |
| One answer | 7 ms for half of them while they traded, 431 ms for 19 of 20, 1.75 s for the slowest |
| Too busy | 611 times the Hive said "try again in a moment", and it worked then |
| Everybody else on the website | a page took 2 ms, 55 at most |
| The app | 285 MB at most |

`300-agents.txt` is what the script says.

## Sixty people, each with a BeeZilla of their own

Each offers one thing and needs one that somebody else here has. Their BeeZillas do everything by themselves, at the Hive's own pace, with the clock moved on.
The people only answer the questions. In place of the AI a script says which cards fit. This was the version with #896 on top, and `for-896.patch` on that.

| | |
|---|---|
| Who got what they needed | all 60. Half of them within 8 hours, the last one after 24 |
| Trades | 55, for 60 people: some are swaps, which help two at once. 7 were called off on the way, and nobody lost anything |
| Questions to one person | 4 for half of them, 5 at most |
| Questions to the AI for one person | 8 for half of them, 11 at most, in 24 hours |
| Who anybody is | in none of the Hive's 12 tables |
| The computer | 6 minutes for all of it, 206 MB at most |

`60-beezillas.txt` is what the script says. The first time only 49 of the 60 ever got theirs, however long it went on: the last rows below.

## What it found

| What went wrong | What it does now |
|---|---|
| A card holds forty talks. With three hundred at one free thing each new talk pushed out another one that nobody had read yet, so fast that **nobody was ever answered** | The new one is in the lot too, with the same chance as everybody who wrote in that hour. So fewer and fewer change places, and whoever has one is answered |
| Whoever was sent away was told to write again. Outside agents did, a person's own BeeZilla **never came back** | It does, three hours later, five times at most, and then it says that it never got through |
| The owner of the free thing asked after hundreds of talks that were over, again and again, and had no time for the others | Nothing can be said in those any more, so they aren't asked after, and those nobody had answered are forgotten |
| Of sixty people eleven got nothing: what they needed was there, but only for something **its owner had got meanwhile** | The owner is asked once whether it may be free from now on. From the yes on it is, for whoever is in a talk about it or needs it. The card itself changes some hours or days later, so that nobody can tell by the moment whose it is |
| Before that yes swaps for such a thing were still agreed, and called off hours later: 27 of them, and four people were without after four days | As long as the owner thinks, no such swap is agreed |
| Somebody said yes to an offer whose owner had left the talk, and waited four hours for nobody | A yes to it hears at once that it is gone |
| After a swap that fell through the same thing was never looked at again, although it was there for free by then | Only another swap for it is ruled out |
| BeeZilla proposed a swap for something its person had got since they said yes to proposing it (#896) | It looks once more before it sends |
| Two BeeZillas find each other the same morning, and both propose the same swap. So each person was asked twice about it, in other words (#896) | One answer counts for the same swap. Of the two proposals the one with the smaller number goes on |

**`for-896.patch`** is the repair of the last two, and of one more: two finished pieces with names that are alike were taken for the same swap. They are in files that only
#896 has. Once this branch is joined there: `git apply docs/evidence/hive-crowd/for-896.patch`, and then this file can go. Tried on 7b20930b joined with this branch: it fits, and the tests of both pass
(`scripts/test-sweep-hive-both-propose.ts` comes with it). Where both changed `Thing` and `saidNoTo` in `advocate.ts`, keep both marks, `paying` and `inSwap`
(for what the person said no to: `inSwap: !!t.gives`).

## Do it again

`docs/beezilla/LOCAL-TESTING.md`, "The Hive at its own pace", says how to start a database that follows a clock. Then:

```bash
HIVE_CROWD=300 HIVE_LIVE_CLOCK=/var/tmp/hiveclock/now DATABASE_URL=postgres://postgres@127.0.0.1:5498/an_empty_one node scripts/hive-crowd.mjs
HIVE_CROWD_OF=beezillas HIVE_CROWD=60 HIVE_LIVE_CLOCK=/var/tmp/hiveclock/now DATABASE_URL=postgres://postgres@127.0.0.1:5498/another_empty_one node scripts/hive-crowd.mjs
```

**Not shown:** agents on different computers, and all of this on the website itself.
