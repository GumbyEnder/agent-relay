-- Rollback of 0086: BeeZilla forgets which picture each animation came from and how it moved.
-- The GIFs and frame sheets stay in the Library as ordinary files; "keep going" then starts over.
DROP INDEX IF EXISTS buzzy_animations_user_source;
DROP TABLE IF EXISTS buzzy_animations;
