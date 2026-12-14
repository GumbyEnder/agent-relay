# BeeZilla desktop: draft release notes

Review only. Nothing in this candidate has been deployed or published. It is based on the Windows 0.3.7 prerelease.

## Changes in the candidate

- Connect now opens BeeZilla instead of Dev Boards. The desktop can pair with a browser session using a short device code. Password sign-in is still available. First-time email-only sign-in needs the separate hosted change below. Pairing is for the current app session.
- Settings shows when there are unsaved edits and when saving finishes. Connecting an account saves that connection directly without discarding other sections' drafts. Buttons use the hosted sharp-corner design, with visible keyboard focus.
- Planner can list, pause, resume, and delete local scheduled jobs. Resuming skips missed runs. A separate date preview counts weekdays, not holidays, without saving or scheduling anything.
- Sketch can go full screen. Escape leaves full screen. Typing shortcuts stay in the focused prompt. Save confirms only when the app acknowledges the current board.
- Talk can find saved local documents and open the exact match without sending the document to the model. Library folders and exact document versions support keyboard navigation. Back returns focus to the item you opened. Saved CSV files can be previewed as a table without sending the file to a model or running formulas.
- Orchestrate keeps recent local draft revisions. The read-only history viewer previews revisions in legacy and newer formats. You can request a plain-text outline that omits prompts, settings and conditions. It cannot restore or run a revision. This is not the full hosted workflow editor.

## Verification and remaining checks

- The functional candidate passed a nonpublishing Linux package build and smoke tests. The history viewer was tested separately with simulated keyboard and interface checks.
- Windows sign-in, installation, upgrade from 0.3.7, and screen-reader checks still need a native Windows machine. A future release also needs the approved publisher trust configuration.
- The [one-file hosted sign-in companion](https://github.com/LockedWater305/agent-relay/commit/1b02e48433f0fdf34c1cdc15be57be9b883c47e4) is separate. It is for review only, is not in the desktop package, and has not been deployed or validated with real email sign-in.
