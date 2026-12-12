-- Empty the book. Id sequences reset. alerts_raw is a temp table in
-- etl/buy_alerts.sql so it is not truncated here. The export writes the empty
-- state to data/state so the next make database_rebuild does not restore the
-- old rows.
TRUNCATE TABLE positions, alerts RESTART IDENTITY;

\i etl/export_book.sql
