-- Rollback of 0098: the video books' records and the shared notes go. The pictures, voices and
-- music they made stay in buzzy_assets (the person's Library), as every made file does.
DROP TABLE IF EXISTS buzzy_video_book_notes;
DROP INDEX IF EXISTS buzzy_video_books_status_idx;
DROP INDEX IF EXISTS buzzy_video_books_session_idx;
DROP INDEX IF EXISTS buzzy_video_books_user_idx;
DROP TABLE IF EXISTS buzzy_video_books;
