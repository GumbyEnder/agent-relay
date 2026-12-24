# Revision 4 image-generation gate incident

Recorded: 2026-09-03T19:26:36Z

## What happened

The Revision 4 fold-study workflow required one saved, visually inspected pilot per fold and explicit owner acceptance before any batch expansion. The hero and benefits workers expanded past their first pilots before that owner-acceptance checkpoint was received.

This was a process failure even though the resulting files are separate full-resolution images rather than collages.

## Verified counts when paused

| State | Count | Detail |
| --- | ---: | --- |
| Saved outputs that pass the internal technical/visual check | 13 | Hero 6, Benefits 3, Profession 1, Kanban 1, Workflow 1, Closing 1 |
| Owner-approved outputs | 0 | The owner has not yet accepted the representative pilots |
| Rejected and quarantined attempts | 7 | Hero 2, Benefits 1, Orchestrator 2, Workflow 1, Closing 1 |
| Accepted originals still required to reach 84 | 71 | Hero 6, Benefits 9, Profession 11, Orchestrator 12, Kanban 11, Workflow 11, Closing 11 |

The first hero pilot is stored under `brand/generated/pilots/`; the other twelve internally passing files are stored in fold-specific `brand/generated/concepts/` folders. Rejected attempts are retained under `brand/generated/rejected/` and excluded from accepted counts.

## Effective paused state

All fold image-generation workers were interrupted before this incident record was written. No scale-out worker or scheduled generation job remains active. Subsequent agent work is limited to read-only source, visual, accessibility, and completeness audits.

Scale-out may resume only after the owner explicitly accepts the saved pilots. The orchestrator fold also requires explicit authorization for one additional corrected pilot because its two permitted pilot attempts failed the flat-colour rule.
