# BeeZilla desktop: draft release notes

Review only. Nothing in this candidate has been deployed or published. It is based on the Windows 0.3.7 prerelease.

## Changes in the candidate

- Connect now opens BeeZilla instead of Dev Boards. The desktop can pair with a browser session using a short device code. Password sign-in is still available. First-time email-only sign-in needs the separate hosted change below. Pairing is for the current app session. If the service cannot confirm a connection, Settings distinguishes that failure from an expired code.
- The desktop microphone recognizer corrects known versions of the name to BeeZilla and the spoken website to `beezilla.net`. It does not change typed text.
- Settings shows when there are unsaved edits and when saving finishes. Connecting an account saves that connection directly without discarding other sections' drafts. Saving or restarting does not relabel the active provider. Buttons use the hosted sharp-corner design, with visible keyboard focus. Closing the Settings panel does not steal focus from a field. Microphone diagnostics no longer save or copy speech text.
- Planner can list, pause, resume, and delete local scheduled jobs. Open “What this job does” to distinguish jobs that share a name. Resuming skips missed runs. A separate date preview counts weekdays, not holidays, without saving or scheduling anything.
- Sketch can go full screen. Escape leaves full screen. Typing shortcuts stay in the focused prompt. Save confirms only when the app acknowledges the current board.
- Desktop voice writes the answer before reading it aloud in order. If playback may have missed part of a reply, the full text stays on screen and a notice says so. The first sound may come later because BeeZilla waits for the written answer.
- If you mix typing and dictation, the words stay in an editable unsent draft. A transcript from a stopped recording or a previous chat cannot send a message. End voice turns off both listening and spoken replies, without clearing a draft. A visible outline marks the typing box when you Tab to it.
- In Talk, late replies no longer replace the most recently selected chat. Voice diagnostics do not log the spoken words or raw transcription errors. Talk can find saved local documents and open the exact match without sending the document to the model. Library folders and exact document versions support keyboard navigation. Back returns focus to the item you opened. Saved CSV files can be previewed as a table without sending the file to a model or running formulas.
- Orchestrate keeps recent local draft revisions. The read-only history viewer previews revisions in legacy and newer formats. You can request a plain-text outline that omits prompts, settings and conditions. It cannot restore or run a revision. This is not the full hosted workflow editor.

## Verification and remaining checks

- The unpacked Windows and Linux builds passed packaged runtime checks. The Windows desktop opened Talk and Settings on a fresh test profile. A synthetic Windows Settings save confirmed the engine restarted and the saved provider read back correctly. The [native Windows check](https://github.com/LockedWater305/agent-relay/actions/runs/49340581726/job/151834419537) also confirmed the BeeZilla name and `beezilla.net`, a complete written reply and all five readback parts in order, and that End voice closed the panel and returned keyboard focus without clearing the draft. The speech service was simulated on the test machine. No microphone, real account, provider, or credential was used.
- No installer or updater feed was published. Actual sign-in, installation, upgrade from 0.3.7, and screen-reader behavior are still unverified. Any future release needs the approved publisher trust configuration.
- The [one-file hosted sign-in companion](https://github.com/LockedWater305/agent-relay/commit/1b02e48433f0fdf34c1cdc15be57be9b883c47e4) is separate. It is for review only, is not in the desktop package, and has not been deployed or validated with real email sign-in.
