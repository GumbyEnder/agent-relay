DROP FUNCTION IF EXISTS issue_device_grant(text, text, text, text, text, text, text);
DROP INDEX IF EXISTS idx_device_grants_ip_created;
DROP INDEX IF EXISTS idx_device_grants_user_status;
DROP TABLE IF EXISTS device_grants;
