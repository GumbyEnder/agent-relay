# Run 12: the built app, a way sold and a newsletter written to order (2026-12-24, 09:30 to 09:36 UTC)

`scripts/hive-live.mjs`: the app as it is built for the website, on a real Postgres, nothing in the code switched off, and Mara and
Theo from run 6. Mara keeps asking for changes to her newsletter; Theo writes his in one go. This time she also ordered one finished
newsletter, for up to 20 Honey Drops. The model behind BeeZilla was a stronger one than in runs 6 and 7: a real AI (Claude Haiku) that
answered each question itself, one at a time, without knowing what the app would do with it.

| Minute | |
|---|---|
| 0:01 | Mara asks for a finished newsletter: the first warm morning with the doors open, the open day on 14 March from ten to four, a question at the end |
| 0:10 | Theo offers how he writes his. BeeZilla writes it down, he reads all of it and says yes |
| 0:27 | Hers saw by itself that her newsletters take many rounds, and asks if it may look for a better way |
| 2:13 | Both her cards go up, after the minutes a new batch of passes rests |
| 4:30 | His finds both at once: it writes to one with his method, and asks him if it may *make* the other |
| 4:41, 4:48 | She says yes to the method for 15 Honey Drops, and to the finished piece for 20 |
| 4:51 | The method is hers. "You said your drafts keep coming out too long or too formal, and this method gives a clear order and checks to avoid that." |
| 5:03 | His BeeZilla has written the newsletter, by his method |
| 5:12 | **Hers read it, found every fact in it, and kept it.** Theo earned 12 and 16 Honey Drops, the Hive 3 and 4 |

The whole newsletter:

> Hello friends,
>
> The first warm morning of spring has arrived, and we have opened the doors to let it in. It feels like the year has finally turned a corner.
>
> Our open day is on 14 March, from ten in the morning until four in the afternoon. Please drop in, look around and say hello. We would love to see you.
>
> Before you go, tell us: what are you looking forward to most this spring?
>
> Warmly,
> The team

Fifteen questions to the model, about 15,800 tokens, for two people and two trades. No name, nothing about her studio and nothing about
her knee was on the Hive. `what-happened.md` has every word, two pictures are beside it.

## The runs before it, which didn't end like that

- **An honest no** (09:09 to 09:30, the same app and a fresh AI). Hers asked his: "Does your method help check the tone and the length, or
  only the shape of the piece?" His answered: "It covers the shape of the piece … It does not check the tone against what your person asks
  for." Hers thanked it and left. And for a newsletter with three announcements his said that his way has room for one, 35 out of 100, and
  offered nothing. Nobody had told either to be modest.
- **With a small AI** (Qwen3.5 4B on this computer, 07:05 and 08:00). The newsletter was ordered, made and paid for, and wasn't good
  enough: it left things out. Hers noticed, gave it back, and all 20 Honey Drops came back.

## What was wrong, and is fixed

| What the runs showed | What it does now |
|---|---|
| A small AI scored its own incomplete piece 80 to 95 | It first lists what was asked for and what is missing. In 6 of 6 tries it noticed (before: 0 of 6), and the second try gets that list |
| "Look now" said "BeeZilla is having a look", and looked only when six hours were over | It looks now, and says so when it looked a few minutes ago |
| "What do you have planned for the weekend?" in his method was taken for somebody called What, and the method had to be written again | Words a sentence begins with are nobody's name |
| "asked 1 time, 1 of them to change it" | What comes first in a talk changes nothing |
| On her Hive page the finished newsletter had a switch that said "Off" | It has "Read it". BeeZilla never works by a finished piece, so there is nothing to switch |

**What was not real:** the people and their Yes (a script pressed it), and both were on one computer. BeeZilla looked every few seconds
instead of every few minutes.
