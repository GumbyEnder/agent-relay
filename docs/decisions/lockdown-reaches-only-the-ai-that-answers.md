# Lockdown reaches only the AI that answers

**Date:** 2026-12-24 · **Status:** implementation choice · Adds to
[The modes do what they say](the-modes-do-what-they-say.md); nothing in it is taken back.

**Why:** Lockdown turned off the web and the makers inside a chat turn, but work went on around it.
The app could still push to the cloud, a typed message was read by up to two more AI models,
music and running video books went on, and pages carried an outside page-view tag.

**Decision:** in Lockdown a typed message goes to the AI that answers it and to nothing else outside
BeeZilla, and the mode's sentence says what still goes out. One sentence serves the website and the
app.

1. **One question, asked fresh.** `lockdownNow` (`lockdown.ts`) reads the saved mode each time. A mode
   that can't be read counts as Lockdown.
2. **Nothing goes up.** The app refuses to push, also after a yes, and asks again before each file and
   each batch. The website takes nothing from a computer while that account is in Lockdown. Coming
   down goes on ([manual](../beezilla/CLOUD-SYNC.md)).
3. **One AI.** No second model picks out facts, names the conversation or proposes next steps: those come
   from the words themselves. Saved flows, board building and browser jobs follow the same rule
   (`theirAi.ts`). When Lockdown comes on halfway, a model that fails is no longer replaced by another,
   and a saved flow's next step runs on the person's own AI. A file's search words are written from its
   request and name, also when Lockdown came on while the file was made. A saved own key that can't be
   used stops the turn before anything is sent; it is never swapped for BeeZilla's account.
4. **No makers, also outside a chat turn.** Music is refused in its one function, so the studio and the
   app's gateway refuse too. A video book finishes the step it is on and waits; it goes on after
   Lockdown. If the mode couldn't be read, it looks again after a minute. Reading a website for a
   business card is refused.
5. **Links wait.** A page link and a document link made earlier stop answering during Lockdown. A document
   link works again afterwards.
6. **No outside listeners.** The browser's own speech service is not used, because it sends the sound to
   the browser's maker. The page-view tag is left out for a signed-in person in Lockdown, and always in
   the app.
7. **Voice too.** The speech AI writes down what is said and reads answers aloud; it never writes the
   answer itself. With no own key both run on BeeZilla's account, which is also the one that answers.
   With an own key saved nothing spoken goes there: voice runs on their own account when that provider
   can hear and speak in the same request shapes (OpenRouter for now), and is off otherwise, with the
   reason shown before the microphone opens (`voiceAccount.ts`). Asked before every request, so it
   counts in the middle of a spoken conversation.
8. **Lockdown that did not save says so.** The pop-up says it is on in this browser only so far, and
   `privacy.js` keeps trying, on the next pages too, until the account has it or something else is
   chosen.

9. **No mail.** A document someone approved for sending stays here, also when it would go to their own
   address: `mailGate.ts` asks for the mode before it reads anything else, and the receipt says Lockdown
   is why. When a teammate presses Approve, both modes count: the account's and the teammate's.
10. **A flow on a schedule is the flow.** It starts the way the Run button starts it, on the person's own
   AI in Lockdown; one with web steps is refused, and its row in Scheduled says so. A note the chat adds
   to the Idea Board is put there by the page itself and goes nowhere, so Lockdown leaves it alone.

## What Lockdown does not do

- **A model that is down is not replaced.** It is tried again, so more turns end with "try again".
- **Speech is heard and spoken by other models than the one that answers.** The speech AI gets the sound
  of what a person says, and the answer when it is read aloud, on the same account as the answer. Typing
  without the voice avoids this.
- **Voice on most own keys.** Only providers someone has tried with a real key go in the table; until
  then those people type.
- **The BeeZilla app on a computer, with no separate own key,** already runs on the person's own account, so voice
  goes on there.
- **It doesn't call anything back.** What was already sent, pushed or started stays so; nothing new starts.
- **An open page on another device may lag.** The server asks for the mode every time, but a page learns it
  when it loads. Until it is loaded again, such a page may still use the browser's speech service or
  count its page views.
- **A picture dropped onto the board from another site** may still be loaded from that site by the browser.
  That is separate work.
- **Scheduled jobs still run,** as Lockdown turns: no web, no makers, one AI.
- **People on the same team** still see a project already shared with them.
- **The app and the website keep separate modes.** On the website, what a person makes is already in their
  cloud account.

**In the code:** `lockdown.ts`, `theirAi.ts`, `voiceAccount.ts`, `cloudSyncLocal.ts`, `cloudSyncCloud.ts`, `sessions.ts`,
`music.ts`, `mailGate.ts`, `scheduledRun.ts`, `videoBookJob.ts`, `pageAnalytics.ts` in `src/lib/buzzy`; the words in
`openBoards.ts` (`MODE_WORDS`) and `public/buzzy/privacy.js`.

**Checks:** `scripts/test-sweep-lockdown-*`, `test-sweep-scheduled-lockdown.ts`,
`test-sweep-no-outside-trackers.ts`, `test-cloud-sync-guard.mjs`, `test-privacy-words.mjs`,
and in a real browser `probe-lockdown-pages.mjs`.

**Supersedes:** the Lockdown sentence of 2026-11-28 and the word "unchanged" beside it. The other two
modes keep theirs.
