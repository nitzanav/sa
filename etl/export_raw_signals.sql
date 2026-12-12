-- Write raw_signals to data/state/raw_signals.csv. Called at the end of
-- etl/etl.sql so the next make database_rebuild reloads the same history.
-- ORDER BY source, ticker, date, analyst, projected_price keeps git diffs small.
\copy (SELECT source, date, ticker, analyst, percent, projected_price, created_at, updated_at FROM raw_signals ORDER BY source, ticker, date, analyst, projected_price NULLS FIRST) TO 'data/state/raw_signals.csv' WITH CSV HEADER
