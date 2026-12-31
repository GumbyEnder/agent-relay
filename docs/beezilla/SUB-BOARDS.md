# Sub-boards: one board hands work to another

The owner, 2026-12-24:

> "Basically, I'm just talking to beezilla, and then it's able to orchestrate across sessions and
> across boards… I pass this information down to this lesser session. And then when you click on
> that lesser session, it opens that board… as a separate tab… so you can go back a session again."

## What a person does

- Say or type it: *"pass this to its own board: …"*, *"research that in the background"*,
  *"give the venue research its own board"*. BeeZilla answers at once, a **Sub-board** card
  appears on the board, and the job runs there while the conversation carries on.
- *"Tell the venue board we only have 500"* adds to that sub-board. *"…but don't do it yet"*
  puts it there and waits.
- By hand: select cards → **New board with these**, or draw a line from a card into a
  sub-board card.
- Press a sub-board card: its board opens as a **tab above Talk to BeeZilla**. The first tab is
  the board you started from; the sub-board also carries a **Back** card.
- The card says how the job stands (Working, Needs you, Done, Stopped, Waiting) and what came
  back. BeeZilla is told the same with each message, so "how is the venue search going?" works.

## How it works

- A sub-board is an ordinary conversation of the person's (in History, with their company and
  Zilla) and its own Idea Board. `src/lib/buzzy/passDown.ts` finds the ask, has the model word
  each job (at most three) and makes the conversation and its board.
- The page runs the job as a normal message (`public/buzzy/sub-boards.js`), so plan limits,
  Lockdown and the person's own AI key hold, and a sub-board cannot pass work on by itself.
- The card is kind `session` (`session` = the conversation it opens; `style: "from"` = the way
  back), saved with the board like any card.

## Limits

- The job runs while BeeZilla is open in the browser. Closing the page stops it; the card then
  says so, and opening it and saying "go" runs it.
- BeeZilla hands work off when asked; it does not decide that by itself.

## Testing

- `npx tsx scripts/test-pass-down.ts` (in `test:ci`): what counts as an ask, the model's answer,
  the reply, and what a board keeps.
- `node scripts/probe-sub-boards.mjs <origin>` (server with `scripts/stand-in-model.mjs`): the
  whole journey in a browser, desktop and phone. 2026-12-24: all checks passed.
