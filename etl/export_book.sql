-- Write alerts and positions to data/state/. Called at the end of
-- etl/sell_alerts.sql, etl/buy_alerts.sql, and etl/alert_buy_truncate.sql so
-- the next make database_rebuild sees the same rows. ORDER BY id keeps the
-- line order stable for git diffs. id is included in the CSV so loaded rows
-- keep the same id; alerts.id is a positions.alert_id foreign key.
\copy (SELECT id, profile, type, alerted_at, alert_strategy, signal_name, signal_date, symbol, analysts, percent, strength FROM alerts ORDER BY id) TO 'data/state/alerts.csv' WITH CSV HEADER
\copy (SELECT id, profile, alert_id, signal_date, symbol, open, lots, buy_date, price, sell_date, sell_price, sell_reason, peak_price FROM positions ORDER BY id) TO 'data/state/positions.csv' WITH CSV HEADER
