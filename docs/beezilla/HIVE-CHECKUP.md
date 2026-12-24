# The Hive check-up: does the Hive work between real accounts?

The Hive (`HIVE.md`) was tried with made-up people. This is how it is tried between real ones, all the time, without anybody's
details ending up in this repository, in a log or in an issue.

## In one breath

Each account checks **itself**. Its owner sees everything; nobody else does. With the owner's yes, nine answers out of fixed lists leave,
under no name. The Hive only counts them. Everybody else hears "most" or "some", and only when ten or more accounts take part. Every day a
job on GitHub tries the Hive between made-up installs, reads those words, and keeps one issue with what to try next. People decide.

```
 the account (src/lib/buzzy)          the Hive (src/lib/hive)          GitHub (.github/workflows/hive-checkup.yml)
 ───────────────────────────          ───────────────────────          ──────────────────────────────────────────
 hiveCheckup.ts    looks, shows  ──►  checkup.ts   adds to the    ──►  hive-lab.ts     made-up installs live some weeks
                   and sends          week's totals, tells             hive-learn.ts   what to try next, in one issue
 advocateSwaps.ts  proposes swaps     bands of ten or more
```

## The switch

**Settings (the gear) → Privacy and approvals → Hive check-up → Share your test scores** (`/buzzy/privacy#checkup`). Off for everyone, with one exception.

- **Check now** shows your own four scores: security, efficiency, opportunity, swaps and trades. It shares nothing, on or off.
- **Turn on** shares nine answers once a week. The page says before that what leaves, lists every question with every answer it can have, and
  afterwards what left last.
- **Turn off** works at once. What hadn't left yet never does, and it stays off.
- **Lockdown** stops it, whatever the switch says. It is looked at before every single request.

**The exception is the site owner's own account.** It starts with the switch on, because the pull request that brought this says so in its first
lines, and only the owner merges it. `ownerStarts` keeps that as narrow as it can be: only on the server that is the Hive itself, only when the private setting
`BZ_ADMIN_EMAILS` holds exactly one address, only when that address is confirmed, and only once. With two addresses there, which one is the
owner is a guess, so nobody starts with it on and the owner presses the switch. No name or address stands in the code.

## What can't get out, and why

| | |
|---|---|
| Names, addresses, words, files, cards | There is no place for them: only the answers in `QUESTIONS` are taken, and one unknown word has the whole thing refused |
| Whose answers they are | They come with a pass the counter signed without seeing (`HIVE.md`, "Why nothing can be tied together"), fetched and used hours or days apart, each in a round in which nothing else of theirs is done there |
| One account's answers | They are added to the week's totals and never written down. One in five was drawn by lot before it left, so no single one proves anything |
| How few take part | Below ten a week isn't told and is deleted when it is over. Nobody hears how many there were |
| One account, by looking twice | A week is told only when its last pass has run out, so its totals can't change between two looks |
| Exact shares | Only "hardly any", "some", "about half", "most", "nearly all" |

**The honest limits.** With only a few accounts, whoever can read the Hive's own database can see small totals and guess whose they
are; the lot makes that a guess and no proof. The counter knows that an account fetched a check-up pass this week, so it knows who takes part, not
what they said. And somebody with many accounts can bend the totals: they are a hint for people, and nothing acts on them by itself.

**With two accounts** the public side says "not enough accounts share their scores yet", and that is all. Each of the two owners sees their own. The daily
job still has its made-up installs to learn from.

## Swaps

BeeZilla used to answer a swap and never propose one, so between two BeeZillas there never was any. `advocateSwaps.ts` proposes:

1. While it looks for something its person needs, it asks whether the card may say what they'd give for it.
   For a finished piece somebody asked for it asks that at once, also at a share of 0, while Honey Drops are off: hardly anybody makes one for nothing. It names
   something they offer, or else a way of working of theirs that isn't on the Hive, or a copy of a recipe on their Idea Board, which they read first. When there is
   nothing, it says so, in Talk too.
2. When it finds a card that needs what its person offers and would give what its person needs, it asks whether to propose that swap.
3. The other side's BeeZilla asks *its* person. Then both look at what the other put in, and both get it at the same moment.

This has nothing to do with the switch. It follows the mode, the share and the approvals like everything on the Hive: at a share of 0 BeeZilla has no other ideas of
its own, and in Lockdown there is no Hive. A no is a no. Two that propose the same swap to each other do it once (`crossing`), and so do two
that meet in several talks and say yes in different ones (`sameAgreed`).
An account that is used a lot has more to offer and to ask for, so the most active meet the most by themselves. Nobody keeps a list of who is active.
How fast it goes is up to `hivePace.ts`: the list of cards changes once a day, and each talk has a clock of its own, so that nobody can be told by when things happen.

## The job on GitHub

`hive-checkup.yml` runs once a day and by hand.

- **try**: `scripts/hive-lab.ts` on a database in memory. Six made-up people live some weeks: two who should swap, one who never wants to, one whose things fit
  nobody, one in Lockdown. Each has made-up private things planted. The job fails when one of them turns up anywhere, when something changes hands without a
  yes, or when totals are told that may not be. It also tries other values of `SWAP_ALIKE` on `fixtures/hive/swap-pairs.json`.
- **suggest**: `scripts/hive-learn.ts` reads those numbers and `GET /api/hive/v1/checkups`, and keeps one issue, "Hive check-up: what to try next". It writes a new
  one only when it has something else to say than before.

It can't do more than that: its token may read the code and write issues. It has no other secret, uses no AI and costs nothing on a public repository. It never merges,
deploys, opens a pull request or changes a setting or a rule. Every sentence it can write stands in `hive-learn.ts`; from outside it takes only numbers and
known words, so nothing somebody sends to the Hive can speak through it. `scripts/test-sweep-hive-checkup.ts` holds all of this to it.

**How it learns.** When a swap was proposed that nobody wanted, or one was missed, add the pair to `fixtures/hive/swap-pairs.json`, in made-up words. The next run says whether another
value does better. When a question or an answer is missing in `QUESTIONS`, add it there and a sentence for it in `hive-learn.ts`.

| Setting | Where | |
|---|---|---|
| `HIVE_URL` | a variable of the repository | The live Hive to read. Left out: `https://app.beezilla.net` |
| `BZ_ADMIN_EMAILS` | the server | See "The switch" |
| `BZ_ADVOCATE=off` | the server | Stops all background work, this too |
