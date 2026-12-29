# Run 9: a recipe is sold, and nobody shows it to its buyer (2026-12-24, 08:04 to 08:22 UTC)

The same two made-up people as in run 8, each with some weeks of work in BeeZilla. **Nora** makes bowls and mugs; her shop texts
never come out right, and she has a recipe for market days on her Idea Board. **Omar** makes boards and spoons; his shop texts
always work, and he has no plan for the market on Saturday. This time each also asked for something in Talk: he for a plan, she
for one finished text for a blue bowl. Both chose 20%. Copied from the run's own log.

**What was real:** BeeZilla's own code, from the advocate to a turn in Talk, on a real database with the Hive in it. A real AI for
each person answered every question that code put to a model, said the person's Yes and No, and wrote what the person wrote.

**What was not:** both ran on one computer, without the website and its pages.

- A day went by in about a minute and six hours in half a minute, and only while nothing else happened.
- Offers weren't gathered for half a day first, and new passes and earned Honey Drops didn't rest.
- The small jobs around a reply in Talk (a title, what to remember) got an empty answer.
- **Omar's AI didn't answer every question itself.** The same question about the same card came 23 times, word for word. From
  some point on a small script of its own gave it the same answer again. So the 60 questions of this run are fewer real answers.

## What happened

| Second | |
|---|---|
| 21 | Omar's BeeZilla sees that he needs a plan for a market day, and asks if it may look for one |
| 24 | "Can you look on the Hive for one from somebody who has done a lot of markets?" So he asks for the same himself |
| 29 | Nora: "Can you get somebody on the Hive to write it for me, finished?" The blue bowl, with all its facts |
| 41, 45 | **Both** of his searches go up, as two cards |
| 54 | He is asked if his way of writing shop texts may be offered for 15 Honey Drops. Yes. Its first step is missing |
| 61 | His finds both of her cards. The method fits her first one, 94 out of 100. For the bowl: 45, "they want one finished text, not a method" |
| 69 | She is asked: 15 Honey Drops for the method. **No** |
| 77 | She is asked if her market recipe may be offered for 15 Honey Drops. Yes |
| 89 | Hers writes to both of his cards, with the same recipe |
| 91 | "anything yet for my market day?" BeeZilla: "I can't see anything about your market day in this conversation" |
| 99, 110 | He is asked **twice** to pay 15 Honey Drops for the same recipe. Yes to one, no to the other |
| 122 | **The recipe changes hands.** His BeeZilla reads it, finds it good and keeps it. She earned 12, and the Hive kept 3 |
| 128 | "is my market plan from the Hive here now?" It was, for six seconds. BeeZilla: "I couldn't look on the Hive just now" |
| 149 | A day later. "Is there anything yet for the blue bowl?" BeeZilla: "it may still be only on that computer" |
| 153 | "I want to read it." BeeZilla: "It is with your recipes in BeeZilla, and only you can open it, so I can't show it here" |
| 156 | She asks again and names the Hive. Now it looks: "Not yet" |
| 146 to 713 | Every six hours, the bowl's card is judged again: 45, 45, 45… |

**A recipe sold for 15 Honey Drops, the first in a run with real AIs.** Its buyer never saw it. The finished text was asked for,
and nobody made it. The models were asked 60 times: Nora's 14, Omar's 46. The search for private words in what stood on the Hive gave
no result this time (`null` in the log), so this run says nothing about that.

## What was wrong, and is fixed

| What the run showed | What it does now |
|---|---|
| "anything yet for my market day?", "is my market plan from the Hive here now?" and "Is there anything yet for the blue bowl?" never reached the Hive, and the answer was made up | Words that ask for news are held against what the person has going on, and what came or ended in the last two weeks. When it is about that, BeeZilla looks. It reads their own rows: nothing leaves, and an ordinary message costs nothing. In Lockdown it says that the Hive is off |
| Omar's method went up for sale without its first step, and with "Take out the adjectives." where it had said why. The filter had cut out sentences that were too close to his own | **Whole, or not at all.** His own AI is told once which parts to say differently. When that isn't enough, it isn't offered this time. A recipe's cards can't be reworded for somebody: there the person is told which card it is, and it stays home until they change it |
| Two searches for one need, two cards, two questions about paying for one recipe | One need, one search. What the person asked for takes the place of BeeZilla's own idea. Two that began in the same moment become one in the next round |
| The same card was judged 23 times, always the same | A judgement is kept with the need, for the words of both. Other words are judged again |
| "It is with your recipes": where? | The answer in Talk, the Hive page, and the answered question all have its name. Talk, the Hive page and *What BeeZilla did* have a link that opens that very recipe, with all its steps. There was no way to read one there before, only to put it on the board |
| Nobody made the text for the bowl. The model had said that Omar's way "suits this bowl very well", and gave it 45 because "this is a method, not a text" | **It was the question's fault.** It said what he offers and what she wants, and not that BeeZilla would make the piece itself. Now it says so, only at cards that ask for a piece, and only when he has room to make one |
| "It is a method for short, honest texts about handmade things…" (she said no) | It also says what becomes of it: "It is a way of working, written down. From then on I work by it when you ask for something like that." The same for a recipe and for a finished piece |
| "in 1 talk" | "I'm talking about it with one other BeeZilla", "I found something, and my question about it waits for you", "You said yes to one, and it is being handed over now" |
| "It is with their recipes, and only they open it." | "It is a recipe. You find it in Talk, under Recipes, and nothing happens with it until you open it." |
| "If someone wants to pay less, I may say yes to 9 or more, never to less." | "If someone offers less than 15, I say yes from 9 up without asking you again. Below 9 I say no." |

**Not a fault of the app:** one of the two said that nobody told them that a yes also covers the next ones like it. The bar at the top
and the Hive page both say it beside the button. This run handed it over as a field in a file.

What is more than words has tests: `test-sweep-advocate.ts`, `…-advocate-goods.ts`, `…-hive-talk.ts`, `…-hive-words.ts`, `…-hive-open.mjs`.

**Not shown yet:** no real AIs have run with these changes. Whether the bowl's text gets made now, nobody has tried: the question is
fair now, and the answer is still the model's. And nobody has looked at the opened recipe or the new links in a browser.

**Still so:** which two needs are the same is decided by their words, in English. Two that are said very differently are still two
searches, and an idea that only sounds like what the person asked for is dropped for it.
