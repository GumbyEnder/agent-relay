-- 0112 — The safety check: what the last one found.
--
-- Owner, 2026-12-23 (issue #874): "the third pillar is security… I'd like to do a security check of your
-- whole install. And they can say, I'm yes, or they can say approve, generally speaking. And then it will
-- go ahead and do these checks in the background for them automatically."
--
-- `buzzy_advocate.checked_on` (0111) already says on which day the last one was. This keeps what it found,
-- so the page can show it: { at, findings: [{ id, level, title, says, link }] }. Sentences and counts only:
-- safetyCheck.ts never writes a private word or a secret in here. It goes with the row when the account is
-- deleted, and with the export (portability.ts).

ALTER TABLE buzzy_advocate ADD COLUMN IF NOT EXISTS safety JSONB;
