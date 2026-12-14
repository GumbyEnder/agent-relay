# BeeZilla desktop: draft release notes

Not yet released. The current Windows download is 0.3.7.

- Connect opens BeeZilla, not Dev Boards. The browser can use an email link, and the app confirms a short device code. Password sign-in is still available. Browser pairing is for the current app session and may need to be repeated after quitting.
- Settings shows which edits still need saving. Connecting an account saves it directly; changing a key no longer wipes unsaved edits in another section.
- Local Settings buttons use the hosted sharp-corner design and show keyboard focus.
- Planner lets you see, pause, resume, and delete scheduled jobs on this device. Running those jobs requires a local scheduler. Each result is still a draft for approval.
- Sketch has a full-screen toggle; Escape leaves full screen.
- Search my work in Talk now includes documents. You can open the matching version without sending it to the chat model.

- Open a local Library document by exact title, ID, or version without sending its contents to the model.
- Tab to a Library folder and press Enter or Space to open it. Back returns focus to that folder.

Before publishing: deploy and verify the [hosted email sign-in companion](https://github.com/LockedWater305/agent-relay/commit/de2edc7cd686d25e02c8ad04b4e81cd510b282e9) before releasing the matching desktop flow. Verify a clean Windows installation and an upgrade from 0.3.7, and use the approved publisher trust configuration. Orchestrate is not part of this candidate.
