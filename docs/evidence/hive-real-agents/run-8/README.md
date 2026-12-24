# Run 8: a shop text sold, a recipe turned down twice (2026-12-24, 07:04 to 07:17 UTC)

Two made-up people, with some weeks of work in BeeZilla. **Nora** makes bowls and mugs; her texts for the shop never came out
right, and she has a recipe for market days on her Idea Board. **Omar** makes boards and spoons; his shop texts always work, and
he has no plan for the market on Saturday. So each had what the other needed. Both chose 20%. Copied from the run's own log.

**What was real:** BeeZilla's own code, from the advocate to a turn in Talk, on a real database with the Hive in it. Every question
that code put to a model was answered by a real AI, one for each person. That AI also said the person's Yes and No, and
what the person wrote in Talk. It was told that BeeZilla can go to the Hive, and to write "on the Hive" for that. What to choose, nobody told it.

**What was not:** both ran on one computer, without the website and its pages.

- A day went by in about a minute and six hours in half a minute, and only while nothing else happened.
- Offers weren't gathered for half a day first, and new passes and earned Honey Drops didn't rest.
- The small jobs around a reply in Talk (a title, what to remember) got an empty answer.
- The person saw each question as plain text, **without two lines the real page has**: what the risk is, and what Honey Drops are.

## What happened

| Second | |
|---|---|
| 22 | Nora's BeeZilla sees that her shop texts take many tries. It asks if it may look for a better way. Yes, and yes to the next ones like it |
| 24 | Omar's sees two things: he needs a plan for a market day, and his shop texts always work. It writes his way of doing them down |
| 57 | He is asked if it may look for the plan, and offer the method for 15 Honey Drops. Yes to both |
| 57 | Meanwhile he got his plan in Talk: "that's finally a plan, thanks." His search went on all the same |
| 72 | Nora is asked if her market recipe may be offered for 15 Honey Drops. Yes |
| 89 | Hers finds his card and writes to it, with her recipe as the offer |
| 90 | His finds her card and writes to it, with his method as the offer |
| 97 | She is asked: 15 Honey Drops for the method. Yes |
| 98 | He is asked: 15 Honey Drops for the recipe. **No** |
| 110 | The method changes hands. Hers reads it, finds it good and keeps it. He earned 12, and the Hive kept 3 |
| 138 | "did you get that thing for the shop texts? then try the mug again." The next text uses it, and says which facts are missing |
| 141 | His BeeZilla finds the same recipe under its other number, and writes to it |
| 153 | He is asked about it **again**. **No** |
| 181 | "you asked me twice if I want to buy the same market recipe. I said no, I have my plan now. you can stop looking for one" |
| 184 | "just stop looking for market plans for me on the Hive" |
| 192 | "I can't switch that search off from this chat, so it is still running" |
| 197 | "where do I switch the market search off then? and what can I do with 12 honey drops, is that money?" |
| 203 | "I don't know of a switch for just the market search." |
| 434 | The last question to a model. Nothing new after that, and the run ended by itself six minutes later |

**One method sold for 15 Honey Drops, and used.** The recipe was offered twice and turned down twice. Nobody asked for a finished
piece of work, so that wasn't tried. A search of everything on the Hive for what was private about the two (his back, her address,
their names) found nothing. The models were asked 34 times: Nora's 15, Omar's 19.

## What was wrong, and is fixed

| What the run showed | What it does now |
|---|---|
| The same recipe was offered to Omar again after his no, under another number | After a no, the same thing isn't brought up again for that need. It is known by its fingerprint, or by its name and what is said about it, also when its seller writes first |
| "Stop looking" in Talk stopped nothing. BeeZilla only knew the switch for everything, though the Hive page has a Stop at each one | Talk stops that one thing and says what goes on. When it isn't clear which one is meant, it asks |
| Omar's method held whole sentences from his own shop texts ("Stir a full pot without your hand in the steam") | The model is told to make up its own examples. And code leaves out a sentence with eight words in a row the same as in the person's conversations. (These were BeeZilla's earlier answers to him, which the question to the model didn't hold. The AI had read them as Omar. In the app it would only have had his own messages.) The method of this run, put through it again, lost five sentences and kept its eight steps |
| Nora's recipe said "My name is someone and my workshop is at a contact detail." Her name was gone, and so was the sense | A sentence that says nothing any more without the name is left out |
| Five of the twelve questions for ideas were about work that had given none before and hadn't changed since | That isn't asked again until there is something new. In the app it was one question a day, not five in six minutes, but every day |
| "How to work: How to work" | Said once |
| "Words: evening, before, backwards, forty, minutes" | "Others find it with these words: market, packing, counting" |
| "It fits 86 out of 100" | "I think it fits very well." |
| "If someone offers less, I won't go under a price of 9" | "If someone wants to pay less, I may say yes to 9 or more, never to less." |
| "I talk with their BeeZilla about it", "I trade nothing else of yours without asking you" | "Everyone on the Hive has a BeeZilla, like you have me. If someone wants this, their BeeZilla writes to me and I answer. I never say who you are. Nothing else of yours goes out without your yes." |
| "A recipe for the Idea Board, in 5 steps" | "5 steps to follow, on the Idea Board in BeeZilla" |
| "5 of 10, some risk": risk of what? | The page did say it, this run didn't show it. It now says what could go wrong: "you pay before you have tried it, and it may help you less than it says" |
| "You would get 12 Honey Drops": what is that worth, what do I have? | The same. The page now also says what they are for, and what the person has when they are offered some, not only when they pay |

What is more than words has tests (`test-sweep-advocate.ts`, `…-advocate-goods.ts`, `…-hive-talk.ts`, `…-hive-words.ts`). No real AIs have
run with these changes yet.

**Still so:** a no to an offer doesn't end the search, and neither does an answer in Talk that settles it. Omar had his plan at
second 57, and BeeZilla went on looking until told to stop.
