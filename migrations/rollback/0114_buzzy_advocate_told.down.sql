-- Rollback for 0114_buzzy_advocate_told.sql
ALTER TABLE buzzy_advocate DROP COLUMN IF EXISTS told;
