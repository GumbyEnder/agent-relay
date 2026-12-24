# Inspiration in three panels: your team, your history, the greater community

**Date:** 2026-12-23 · **Status:** decided

**Owner's words:** "On the inspiration list, rather than opportunities for you, it should say from your team,
from your history, from the greater community. 2 rows for each, with the greater community just going
infinitely long. All of these have like music, 2026, 12, 22, blah, blah, blah. Instead, they should have
actual names. Whenever you generate music, you should generate a name that is genre / primary instrument /
vocals or instrumental. That way it has something to hook onto. And the music, all pictures, whatever filters,
documents filters, those have got to be at the top no matter what. So you can say all or music across all those
panels. And if there isn't like 2 rows of panels for music, it should automatically just trim that panel down to
1 … Right now it's 2 and then 1, and then shared by people in the open. It's a little confusing, to be honest.
The whole way it's laid out isn't spaced properly and structured properly for understanding."

And on video books: "I don't know why they didn't show up under my inspiration so I could see them easily. …
I feel like the end product should be there."

**Decision:**

1. **Three panels, always in this order:** From your team (what people in the companies you belong to share),
   From your history (what you made, finished books included), From the greater community (what others share in
   Open). One with nothing in it says so in a line ("No music yet."), so the page always looks the same.
2. **Two rows each;** "Show all" opens the rest of the first two. The community reads on as you scroll, a page at
   a time. A panel with too little for two full rows, for the chosen filter, is one row high.
3. **The filters stand above all three and apply to all three:** All, Pictures, Videos, Music, 3D, Documents,
   Slides, Websites, Books, Chats. They stay in sight while you scroll (not on a phone, where the header already
   takes that room).
4. **Songs have names:** "Lo-fi / piano / instrumental". BeeZilla writes the name when it makes the song. A song
   made before this, whose file is only a kind and a date, is named from what was asked for.
5. **Your team means people who joined the same company.** Work people share with everyone is the community, and
   seeing it joins you to nothing.
6. Lockdown still hides Inspiration.

**In the code:** `public/buzzy/inspiration.js` (the panels), `open-boards.js` (the cards of what others share),
`src/lib/buzzy/openBoards.ts` (`team`, `kinds`, `song`, `?before=`), `songNames.ts`, `fileNames.ts`. Guarded by
`scripts/test-open-boards-ui.mjs`, `scripts/test-open-boards.ts`, `scripts/test-song-names.ts` and the
real-browser `scripts/probe-open-boards.mjs`.

**Supersedes:** the section names "Opportunities for you", "Boards people share" and "Boards you built on" in
[The modes do what they say](the-modes-do-what-they-say.md); what the modes do is unchanged.
