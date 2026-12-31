-- Rollback of 0107: the connected accounts and the delivery-attempt audit go away.
-- The kind constraint goes back to the two original words (any rows using the new
-- ones would have to be dealt with first — rollback is an ops decision, not automatic),
-- and the 'approved' status added for the one-shot delivery gate is removed again.
DROP TABLE IF EXISTS buzzy_delivery_attempts;
DROP TABLE IF EXISTS buzzy_connected_accounts;
ALTER TABLE buzzy_outbound_actions DROP CONSTRAINT IF EXISTS buzzy_outbound_actions_kind_check;
ALTER TABLE buzzy_outbound_actions
  ADD CONSTRAINT buzzy_outbound_actions_kind_check
  CHECK (kind IN ('email', 'share_link'));
ALTER TABLE buzzy_outbound_actions DROP CONSTRAINT IF EXISTS buzzy_outbound_actions_status_check;
ALTER TABLE buzzy_outbound_actions
  ADD CONSTRAINT buzzy_outbound_actions_status_check
  CHECK (status IN ('pending', 'blocked', 'sent', 'cancelled'));