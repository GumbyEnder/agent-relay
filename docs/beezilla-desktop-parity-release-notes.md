# BeeZilla desktop: draft release notes

Review only. Nothing in this candidate has been deployed or published. It is based on the Windows 0.3.7 prerelease.

## Changes in the candidate

- Recognized standalone recall questions no longer add or replace decisions in the brief, even if the reply proposes one. This does not turn off ordinary chat history, change explicit requests to save facts, or suppress a separate draft request.

- A memory-only request does not open Library work. An explicit draft request can accompany a memory request and stays unapproved for review. This does not send anything, schedule a reminder, or change chat history. Offline regression and Windows package checks passed.

- Sketch does not automatically save an untouched or already confirmed board when you leave. An actual unsaved edit can still be saved or retried. This does not merge simultaneous edits from two windows.
- Recent work follows the selected workspace. Late replies from an earlier workspace cannot replace the current list. Account-wide search remains separate.
- If transcription stalls, Talk shows that the microphone is paused, stops waiting after 60 seconds, and keeps a typed draft. Restart dictation yourself if you want to retry; stopping the wait cannot recall audio already sent.
- Planner verifies the job's current status after pause or resume, removes stale rows on sign-out, and offers a read-only reload when it cannot confirm the change. It does not silently repeat an action.
- Settings reports the final local engine restart after Connect, rather than an earlier result. This does not change sign-in or credential storage.

- Moving a Windows desktop app folder no longer makes the local database run already-recorded migrations again. Existing migration records and timestamps are kept. This prevents an extra empty ‘Past chat’ caused by some earlier replays, but does not remove any existing chat or message.
- Recent work has separate Open, Rename, and Delete buttons. Enter and Space activate the focused button. Rename uses an editor with Cancel and returns focus to that row; changing the title updates the button labels. Deletion still requires confirmation.

- **Sketch project protection:** loading or failed existing projects cannot save over the stored board. After a successful load, normal saves still work. Reopened pictures have separate move and resize handles even when they use the same image. This fixes a reproduced Windows 0.3.7 source issue; until an approved update ships, avoid opening existing Sketch projects in that version. This does not recover previously overwritten drawings.
- In Talk, opening History moves keyboard focus to Close. Closing or pressing Escape there returns focus to History, and the closed drawer leaves no hidden tab stops.
- Planner distinguishes duplicate job names in their Delete buttons and confirmation titles without exposing IDs or prompts. Cancel returns focus to the same job.
- Desktop applies replaced or removed Intelligence, Search and Music settings to the next local runtime without retaining a key from its previous run. Blank optional Intelligence fields no longer keep earlier values. An explicit environment override remains separate from credentials saved in Settings.

- Connect now opens BeeZilla instead of Dev Boards. The desktop can pair with a browser session using a short device code. Password sign-in is still available. First-time email-only sign-in needs the separate hosted change below. Pairing is for the current app session. If the service cannot confirm a connection, Settings distinguishes that failure from an expired code.
- The desktop microphone recognizer corrects known versions of the name to BeeZilla and the spoken website to `beezilla.net`. It does not change typed text.
- Settings shows when there are unsaved edits and when saving finishes. Connecting an account saves that connection directly without discarding other sections' drafts. Saving or restarting does not relabel the active provider. Buttons use the hosted sharp-corner design, with visible keyboard focus. Closing the Settings panel does not steal focus from a field. Microphone diagnostics no longer save or copy speech text. Focus and help text are easier to see, and long log paths wrap when zoomed.
- Planner can list, pause, resume, and delete local scheduled jobs. Open “What this job does” to distinguish jobs that share a name. Resuming skips missed runs. A separate date preview counts weekdays, not holidays, without saving or scheduling anything.
- Sketch can go full screen. Escape leaves full screen. Typing shortcuts stay in the focused prompt. Save confirms only when the app acknowledges the current board. The drawing tools expose the selected tool to assistive technology.
- Desktop voice writes the answer before reading it aloud in order. If playback may have missed part of a reply, the full text stays on screen and a notice says so. The first sound may come later because BeeZilla waits for the written answer.
- If you mix typing and dictation, the words stay in an editable unsent draft. A transcript from a stopped recording or a previous chat cannot send a message. End voice turns off both listening and spoken replies, without clearing a draft. A visible outline marks the typing box when you Tab to it.
- In Talk, late replies no longer replace the most recently selected chat. Voice diagnostics do not log the spoken words or raw transcription errors. Talk can find saved local documents and open the exact match without sending the document to the model. Library folders and exact document versions support keyboard navigation. Back returns focus to the item you opened. Saved CSV files can be previewed as a table without sending the file to a model or running formulas. The session-files shelf now distinguishes sign-in and loading problems from an empty list and shows when results are limited. Use the Library filter to find paths by the names of already-loaded folders and session files. It does not make new requests or keep your search.
- Orchestrate steps can be selected and connected by keyboard, and inspector fields have connected labels. Adding a step to a reopened draft picks an unused ID and a clear starting position without changing existing approvals or connections.
- Orchestrate keeps recent local draft revisions. The read-only history viewer previews revisions in legacy and newer formats. You can request a plain-text outline that omits prompts, settings and conditions. It cannot restore or run a revision. This is not the full hosted workflow editor.

- When you ask Desktop to keep an answer in chat or not to save, it no longer creates or updates a Library draft. This does not turn off ordinary history.

- The update panel shows when a check fails or updates are unavailable, rather than calling the app up to date. A downloaded update installs only after you choose Restart and install.
- Intelligence Settings retires old connection and save messages when you change providers or take another action. Unfinished custom-key edits stay visible.
- Library Copy text waits for confirmation. If copying is blocked, it offers retry or Markdown download without moving keyboard focus.
- In Orchestrate, Escape cancels an unfinished connection from the step editor without clearing typed edits. The next Enter edits the step instead of connecting it.

## Verification and remaining checks

- Windows verification for the recall guard passed typechecking, simulated recall and draft checks, desktop startup in a temporary profile, and a Settings save in the Windows renderer. Tests used an unsigned package directory with publishing disabled. No real microphone, account, provider, installer, or update feed was used.
- In 14 focused Settings checks using simulated late save results, an older save did not replace newer key, model, or URL edits or mark them as saved. The desktop Talk composer has only Mic and Send beside the text box; the hosted Advocate and Orchestration controls are not part of that desktop screen. These checks do not establish screen-reader or high-zoom behavior.

- Windows packaged smoke confirmed that hiding a clean or already-saved Sketch board makes no automatic write and that an edited test board still saves. Chrome with synthetic workspaces confirmed Recent work switching and delayed replies. The Planner, voice and Connect regressions passed with simulated jobs, transcription and engine state; no real providers or schedules.
- Windows runtime migration checks preserved existing records, draft ownership, and authored revisions with the app in the same or a different folder. A previously moved test profile kept both its original message and an existing empty chat. An earlier packaged smoke also confirmed Recent work rename and Sketch saving. Synthetic data only; not a signed installer upgrade or release.
- An earlier Windows smoke confirmed slow and failed Sketch loads made no writes, while a normally loaded synthetic board saved and reopened with its drawing and two distinct pictures intact. It also confirmed History focus and passed the credential handoff fixtures. A separate three-launch test confirmed saved and replaced settings and that removal stayed in effect after relaunch. This was the unpacked app on a disposable profile, without a real account, provider, update feed, or installer.
- The combined Windows smoke test confirmed update status, provider selection feedback, Library copy success and denial with a simulated clipboard, and Escape canceling a connection without adding an edge. The app ran from an unsigned directory with updates off and a disposable profile. No real clipboard contents, update feed, account, or installer was used.
- The unpacked Windows and Linux builds passed packaged runtime checks. The Windows desktop opened Talk and Settings on a fresh test profile. A synthetic Windows Settings save confirmed the engine restarted and the saved provider read back correctly. The native Windows check also confirmed the BeeZilla name and `beezilla.net`, a complete written reply and all five readback parts in order, and that End voice closed the panel and returned keyboard focus without clearing the draft. The speech service was simulated on the test machine. No microphone, real account, provider, or credential was used.
- No installer or updater feed was published. Actual sign-in, installation, upgrade from 0.3.7, and screen-reader behavior are still unverified. Any future release needs the approved publisher trust configuration.
- The one-file hosted sign-in companion is separate. It is for review only, is not in the desktop package, and has not been deployed or validated with real email sign-in.
