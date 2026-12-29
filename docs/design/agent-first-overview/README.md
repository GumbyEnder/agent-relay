# Agent-first Overview redesign (approved by Shane, Dec 29, 2026)

Mockup only. All numbers are sample data. `mockup.html` is self-contained; click a mission to open the detail panel.

- `current-board.png`: today's DevBoard APP board, for comparison
- `mockup-dark.png`: Overview (default)
- `mockup-detail.png`: single-click detail panel
- `mockup-light.png`: light theme

Premise: agents create, claim, move and deliver missions. Humans glance, answer, and approve.

1. One 48px top bar: logo, board switcher, Overview / Missions / Agents / Activity, Cmd-K search (create lives here, no big +Mission), active-agent avatars only, account menu.
2. Needs you (hero): open calls with quick-reply option buttons; Review items with PR #, CI checks, diff stats, Approve / Request changes.
3. Now running: one row per running mission: agent, mission, latest progress, heartbeat, elapsed, PR + CI, tokens, cost. Inactive agents collapse to a count.
4. Queue: dense one-line rows grouped Ready / Inbox / Blocked (priority dot colored only for P0/P1, max one tag, agent, age). Done collapsed to "N done this week" with sparkline.
5. Detail panel on single click: id, status, priority, agent, heartbeat, usage, objective, acceptance checklist, PR card, activity + comment thread with composer.
6. Visual system: neutral near-black / white, hairline borders, 13px body / 12px secondary sans, one restrained accent, color only for P0/P1 and live/failed states.
