# Agent-first Overview (preview)

Shane-approved agent-first Overview redesign (umbrella mission `msn_l3luwsg7pjyo`), built from
`docs/design/agent-first-overview` (branch `design/agent-first-overview`).

## Preview routes and flag

- `/overview` → redirects to `/?view=overview` (preview route).
- `/?view=overview` → renders the Overview directly.
- `/` (no `view`) → unchanged kanban board (labeled **Missions** in the Overview top bar).
- Opt-in default for one operator's browser: `localStorage.setItem("ar.defaultOverview", "1")`
  (remove or set `"0"` to revert). Default for all operators stays the kanban until Shane approves cutover.

## Top bar navigation

Single 48px bar: logo, board switcher, **Overview / Missions / Agents / Activity**,
`⌘K` / `Ctrl+K` search-or-command palette (creation lives inside the palette), active-agent
avatar stack (agents with a heartbeat in the last 15 minutes, excluding demo/QA/`operator`
pseudo-agents), Dark/Light toggle, and a `⋯` menu (New mission, theme, Help, Account).

## What is wired to real data

- **Needs you**: open human calls with quick-reply option buttons (resolved via `/calls/:id/reply`)
  and Review missions with **Approve** (`review → done`, confirmed) and **Request changes**
  (posts a mission comment and returns the mission to `ready`).
- **Now running**: agent, mission, latest progress note, heartbeat age, elapsed claim time,
  PR link parsed from mission artifacts, self-reported token/cost usage.
- **Queue**: dense rows grouped Ready / Inbox / Blocked with priority dots colored only for P0/P1,
  max one tag, agent, and age; contextual Filter popover (priority / agent / tag) with active
  chips. Done collapses to `N done this week` + a 7-day sparkline, expandable to a 20-row slice
  with **Load more**.
- **Single-click detail panel**: inline right-hand panel with id, status, priority, agent,
  heartbeat, usage, Markdown-rendered objective, acceptance checklist, PR card, activity/comment
  timeline, and a comment composer (`POST /api/agent/missions/:id/comment`). Status selector and
  "Edit / full controls" (opens the existing mission drawer) sit near the top.
- **Data honesty**: CI status is shown only when a mission carries an explicit CI tag
  (`ci:passing`, `ci:failing`, `ci:pending`, etc.); unlinked CI is labeled as not reported.
  Diff stats are not shown until PR metadata is available on the card.

## Kanban (Missions) and shared polish included

- Slim mission cards (title, P0/P1-only colored priority dot, max one tag, agent avatar, relative
  time), single-click opens the detail drawer, no inline `→` move arrows or drag grips.
- Ops feed starts collapsed by default on Board view and filters `agent_registered` noise; open
  feed strips raw `\n` escapes.
- Markdown renders in the mission drawer's Objective / Context / Constraints / Acceptance and in
  Overview comments (safe React nodes, no `dangerouslySetInnerHTML`).
- Analytics defaults to 7d; Done column caps at 20 cards with **Load more**; board list shows a
  skeleton rather than flashing "No boards yet" before initial load completes.
- Neutral dark (`#0d0e10`) and light (`#f7f7f8`) palettes scoped to the Overview using the
  mockup's exact tokens (hairline borders, 6–8px radii, 13px body / 12px secondary).

## Verification

```bash
npm run typecheck
npm run build
npm run test:agent-overview
npx tsx scripts/test-board-view.ts
npx tsx scripts/test-board-engine.ts
```
