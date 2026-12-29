-- Undo 0110: the Hive's own tables. Honey Drops still out as notes are lost with hive_keys, so put
-- them back first (hive_honey_moves holds what each account took out and put back).
DROP TABLE IF EXISTS hive_fees, hive_changed, hive_goods, hive_deals, hive_messages, hive_talks, hive_reports, hive_worth,
  hive_cards, hive_visits, hive_honey_moves, hive_passes_given, hive_spent, hive_keys;
