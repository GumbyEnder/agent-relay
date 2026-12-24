-- 0112 — The safety check: what the last one found.
--
-- Decided 2026-12-23 (issue #874): security is the third pillar. BeeZilla offers to check a person's
-- set-up; they agree once, or for good, and then it is done in the background.
--
-- `buzzy_advocate.checked_on` (0111) already says on which day the last one was. This keeps what it found,
-- so the page can show it: { at, findings: [{ id, level, title, says, link }] }. Sentences and counts only:
-- safetyCheck.ts never writes a private word or a secret in here. It goes with the row when the account is
-- deleted, and with the export (portability.ts).

ALTER TABLE buzzy_advocate ADD COLUMN IF NOT EXISTS safety JSONB;
