# Run 10: a finished piece, asked for, made, paid and handed over (2026-12-24, 08:58 to 09:10 UTC)

The same two made-up people as in runs 8 and 9. **Nora** makes bowls and mugs; her shop texts never come out right. **Omar** makes boards
and spoons; his shop texts always work, and he has no plan for the market on Saturday. Both chose 20%. Copied from the run's own log.

**What was real:** BeeZilla's own code, from the advocate to a turn in Talk, on a real database with the Hive in it. A real AI for
each person answered every question that code put to a model, said the person's Yes, and wrote what the person wrote.

**What was not:** both ran on one computer, without the website and its pages.

- **Nora was told beforehand** that somebody else's BeeZilla can write the text for her, finished, and that she would give Honey Drops
  for that. So this run doesn't show that a person would think of it by themselves.
- A day went by in seconds, and only while nothing else happened. Offers weren't gathered for half a day first, and new passes and
  earned Honey Drops didn't rest. So "92 seconds" below is no promise: with the real waits it takes hours.
- The small jobs around a reply in Talk (a title, what to remember) got no real answer.
- Both said yes to every question they answered. Nothing here shows what a no does.

## What happened

| Second | |
|---|---|
| 20 | Nora's BeeZilla sees that her shop texts never work, and asks if it may look for a way to write them |
| 22 | Nora: "can somebody on the Hive who is good at this write it for me, finished?" The blue bowl, with all its facts |
| 26 | Omar is asked if BeeZilla may look for a market plan. Three seconds later he asks for one himself, in his own words |
| 33, 37 | Both of Nora's cards go up: one finished text, and a way to write such texts |
| 48 | Omar is asked if his way of writing shop texts may be offered for 15 Honey Drops. Yes |
| 66 | He is asked if his AI may make the bowl's text for somebody. Yes |
| 76 | Nora is asked: the method, 15 Honey Drops. Yes, at 82 |
| 84 | Nora is asked: the bowl's text, 15 Honey Drops. "You have 100." Yes, at 92 |
| 93 | **The method changes hands.** Hers reads it, finds it good and keeps it |
| 104 | **Omar's AI has written the bowl's text**, by his method. It is checked against her list: nothing is missing |
| 114 | **Paid, and it changes hands.** Hers checks all eleven things she asked for: 92 out of 100 |
| 137 | A day later. "is the bowl text here? show it to me" BeeZilla: "I can't see a bowl text in this conversation" |
| 145 | "no, I mean the one I paid 15 Honey Drops for on the Hive." Now it looks: "It's here", with a link that opens it |
| 156 | "that one is good, I can use it. now do the mug for the shop too." The text is made **without** the method she had bought |
| 344 | Omar: "Still nothing for Saturday?" BeeZilla: "I don't see what you are waiting for" |
| 352 | He names the Hive. Now it looks: nothing yet. It offers to write a plan itself, and he likes that one |

**A finished piece of work, asked for by one person and made by the other's BeeZilla: the first in a run with real AIs.** This is it:

> **Blue stoneware serving bowl**
>
> Bring salad for six to the table in one bowl. The blue glaze gets darker towards the bottom, so you see the deepest blue when the salad
> is nearly gone.
>
> Can it go in the dishwasher? Yes. In the oven? No, it's for serving, not for baking. If you have two, they stack.
>
> Handmade stoneware. 28 cm wide, 9 cm high, 1.1 kg.

Nora paid 30 Honey Drops and has 70. Omar earned 24 and has 124. The Hive kept 6. Nobody had a market plan for him: this time Nora wasn't
asked to offer hers. The models were asked 39 times: Nora's 18, Omar's 21. The search for private words on the Hive gave no result
(`null` in the log), so this run says nothing about that.

## What was wrong, and what is changed since

| What the run showed | What it does now |
|---|---|
| "is the bowl text here? show it to me" and "Still nothing for Saturday?" matched no list of words, so the model knew nothing | While something of theirs is on the Hive, or came in the last seven days, every ordinary message has a short note of it, with the link, and the model decides. It says "only bring it up if what they say is about it". On such a message nothing new is started on the Hive. What counts as a yes is unchanged |
| The mug's text was asked for, and the method bought for just that stayed out | A skill from the Hive is also found by what it was got for: the words of that search. Of 34 new labelled messages 27 were right before and 33 are now. A wrong skill comes up as rarely as before: 2 in 264 |
| Two questions of 15 Honey Drops, eight seconds apart, for nearly the same need | The second waits until the first is over, or a day |
| The second said "You have 100", with 15 promised | "You have 85 left. Another 15 are set aside for what you said yes to already." The Hive page counts the same way |
| "Offering something you saw on the Hive. Someone is taking it right now.", about a text he was making himself | "Making a piece of work for someone on the Hive. They agreed, and it is being made and handed over now." |
| "It takes up to 8 small questions to your AI, out of your share. You have about 1738 left right now." | "Making it uses a little of the AI use you gave me: less than 1 part in 100 of what is left this month." |
| "you can read the piece with your skills" | "It is on the Hive page, under Your skills." |
| "If someone offers less than 15, I say yes from 9 up without asking you again." | "If someone offers a little less than 15, I may take it. I never take less than 9." |
| "It is a way of working, written down. From then on I work by it…" | "It is a set of steps for me to follow, not a finished text or picture. The next time you ask me for something like this, I do it that way." |
| Omar's first question had other words than his request: it was BeeZilla's own idea, asked three seconds before he wrote. His yes came when it was gone already | An idea says so: "I thought of this myself, from what you worked on lately. It isn't something you asked me for." |

**Looked into, and left as it is:**

- "ask BeeZilla in the app to push it to the cloud" comes from what every turn is told about where things are kept (`whereThingsLiveNote` in
  `cloudSync.ts`). It isn't the Hive's. The new note says that what came from the Hive is in their account and not on some computer.
- Her AI had also written "If it was made earlier, look in your Library." She never saw it. The check for false claims (`deliveryClaims.ts`)
  takes out every sentence with "in your Library" when nothing was made in that turn. That is meant for "It's in your Library". It
  took a piece of advice here, and the advice was wrong: the text wasn't in the Library.

What is more than words has tests: `test-sweep-hive-near.ts`, `…-hive-talk.ts`, `…-hive-words.ts`, `…-advocate-goods.ts`, `…-skills.ts`.

**Not shown yet:** no real AIs have run with these changes. That a real model leaves the Hive out when nobody asks about it is asked of it
in the note, and only a run can show it. The 34 new messages were written by whoever wrote the rule, so real ones will do worse.

**Still so:** with the note beside it, an answer comes all at once and not word by word, because a tool is on offer in that turn. And a text
that is asked for in words that name nothing of what was looked for is still made without the method.
