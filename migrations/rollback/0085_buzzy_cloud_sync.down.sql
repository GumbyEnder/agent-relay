-- Rollback of 0085: computers stop being linked and nothing comes down any more. Every
-- conversation, board, file and agent already brought down stays on the computer, and
-- everything in the cloud stays in the cloud; only the bookkeeping of what is in both places
-- (and the links' keys, which stop working) goes.
DROP INDEX IF EXISTS buzzy_sync_offers_user_idx;
DROP TABLE IF EXISTS buzzy_sync_offers;
DROP INDEX IF EXISTS buzzy_sync_map_cloud_idx;
DROP TABLE IF EXISTS buzzy_sync_map;
DROP TABLE IF EXISTS buzzy_sync_link;
DROP TABLE IF EXISTS buzzy_sync_link_codes;
DROP INDEX IF EXISTS buzzy_sync_devices_user_idx;
DROP TABLE IF EXISTS buzzy_sync_devices;
DROP TRIGGER IF EXISTS buzzy_document_versions_sync_at ON buzzy_document_versions;
DROP TRIGGER IF EXISTS buzzy_picture_looks_sync_at ON buzzy_picture_looks;
DROP TRIGGER IF EXISTS buzzy_asset_tags_sync_at ON buzzy_asset_tags;
DROP TRIGGER IF EXISTS buzzy_chat_pictures_sync_at ON buzzy_chat_pictures;
DROP TRIGGER IF EXISTS buzzy_assets_sync_at ON buzzy_assets;
DROP TRIGGER IF EXISTS buzzy_chat_messages_sync_at ON buzzy_chat_messages;
DROP FUNCTION IF EXISTS buzzy_sync_at_touch();
ALTER TABLE buzzy_document_versions DROP COLUMN IF EXISTS sync_at;
ALTER TABLE buzzy_picture_looks DROP COLUMN IF EXISTS sync_at;
ALTER TABLE buzzy_asset_tags DROP COLUMN IF EXISTS sync_at;
ALTER TABLE buzzy_chat_pictures DROP COLUMN IF EXISTS sync_at;
ALTER TABLE buzzy_assets DROP COLUMN IF EXISTS sync_at;
ALTER TABLE buzzy_chat_messages DROP COLUMN IF EXISTS sync_at;
ALTER TABLE buzzy_agent_starters DROP COLUMN IF EXISTS agent_id;
ALTER TABLE buzzy_agent_seed DROP COLUMN IF EXISTS agent_id;
-- History entries that came from the other side become ordinary saves.
UPDATE buzzy_whiteboard_versions SET reason = 'save' WHERE reason IN ('cloud', 'pushed');
ALTER TABLE buzzy_whiteboard_versions DROP CONSTRAINT IF EXISTS buzzy_whiteboard_versions_reason_check;
ALTER TABLE buzzy_whiteboard_versions ADD CONSTRAINT buzzy_whiteboard_versions_reason_check
  CHECK (reason IN ('save', 'restore'));
