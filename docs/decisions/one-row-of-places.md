# One row of places, and More

**Date:** 2026-12-23 · **Status:** decided

**Why:** with Library, Hive and the rest, the row of places had become too full to take in. What doesn't
fit waits in a menu at its end.

**Decisions:**

1. **The places are one line**, on every page and at every width: Inspiration, History, Scheduled,
   Library, Memory, Experts, Recipes, then Hive, then **More** with a down arrow.
2. **More holds the rest:** Sketch, Orchestrate, Music studio, What BeeZilla can do, Download, Honey,
   Publish, and the tabs that don't fit. The row is measured, so there is no list per device: the
   last tabs go under More one by one and come back when there is room.
3. **You always see where you are.** On a page that lives under More, the button carries that page's
   name and is lit.
4. **It closes on a choice, its X, or Esc,** never on a press beside it (`nothing-closes-on-outside-click.md`).
5. Privacy and approvals, and Getting started, are in the gear and under your name, not in the row.

**In the code:** `public/buzzy/places.js` decides what is in sight; `nav.js` LINKS is still the one
list of places. Guards: `scripts/test-sweep-places-row.mjs`, `scripts/test-download-page.ts`,
`scripts/probe-board-share.mjs` (browser).

**Supersedes:** "one long row, no More menu" of 2026-11-20
(`BEEZILLA-SCREEN-RULES.md`), when the row had eleven places. It has fifteen now.

## 24 December 2026: More stands where Recipes did

The owner: "Where recipes is now, there should be the more button, so we don't have 2 lanes of buttons. Or any
time on any screen size when it gets too much, there should be the more button." So Recipes waits under More
as well. The row reached the live site with this.
