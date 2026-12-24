-- Rollback of 0104: the listing table goes away. A listing is a copy of the person's
-- own board rows; the boards themselves stay, and a listing can be made again after a
-- migration re-creates the table.
DROP TABLE IF EXISTS buzzy_store_listings;