-- 0093: Conversations can be pinned, carry a category, and keep a title that follows them.
--
-- The History tab shows one bot's conversations at a time. A person can pin the ones they
-- come back to, every conversation gets a category (with an emoji in the list), and the
-- title is refreshed by the summariser as the conversation moves on.
--
--   title_custom  true once a person typed the title by hand. The summariser never
--                 overwrites a custom title; it only renames conversations whose title
--                 is still automatic.
--   pinned_at     when the person pinned it; NULL = not pinned. Pinning is not activity,
--                 so it never touches updated_at.
--   meta_changed_at  when the conversation last changed without being used: a pin put on
--                 or taken off, or the summariser writing its title, summary or category.
--                 NULL = never. Neither is activity, so neither moves updated_at, but cloud
--                 sync reads this beside updated_at to see that a conversation changed
--                 (src/lib/buzzy/cloudSync.ts): the change still reaches a linked computer,
--                 and a computer that has not seen it cannot push over it.
--   category      a key from src/lib/buzzy/sessionCategories.ts; NULL = not worked out yet
--                 (the list computes one on the fly and the summariser stores it).
ALTER TABLE buzzy_sessions
  ADD COLUMN IF NOT EXISTS title_custom    BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pinned_at       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS meta_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS category        TEXT;

-- Backfill title_custom CONSERVATIVELY: a title a person typed must never be overwritten later,
-- so every title that cannot be proven automatic is marked custom.
-- Automatic titles so far are only (a) empty / NULL / 'New session', and (b) the one derived
-- from the person's first message (its first clause, at most 9 words, trailing , ; : removed,
-- at most 70 characters), which is always a prefix of that message once its whitespace is
-- collapsed to single spaces and then trimmed (the order the title is made in).
-- So a row is custom when its title is non-empty, is not 'New session', and is NOT such a prefix.
-- A row with no person message and a non-default title (a job's name, say) counts as custom.
-- The prefix test uses left() = rather than LIKE, because % and _ inside a title would act as
-- wildcards. Rows with an automatic title stay false, so the summariser can keep it fresh.
UPDATE buzzy_sessions s
SET title_custom = true
WHERE s.title_custom = false
  AND s.title IS NOT NULL
  AND btrim(s.title) <> ''
  AND s.title <> 'New session'
  AND NOT COALESCE((
    SELECT left(btrim(regexp_replace(m.content, '\s+', ' ', 'g')), length(s.title)) = s.title
    FROM buzzy_chat_messages m
    WHERE m.session_id = s.id AND m.user_id = s.user_id AND m.role = 'user'
    ORDER BY m.created_at ASC
    LIMIT 1
  ), false);

-- The History tab lists a person's pinned conversations first.
CREATE INDEX IF NOT EXISTS idx_buzzy_sessions_pinned
  ON buzzy_sessions (user_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;
