-- Rollback of 0106: the kept takes go away. Nothing else reads them; the voice is asked again when somebody wants a count.
DROP TABLE IF EXISTS buzzy_voice_takes;
