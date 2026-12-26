-- Runs the real SQL against etl/test/fixtures/yahoo_quotes.csv in a throwaway
-- schema. etl/test/run.sh generates etl/test/tmp/ and runs this file from the
-- repo root. public stays off search_path, so a table missing here fails
-- instead of resolving to production. Never wrap an \i in BEGIN: the load
-- file's own COMMIT would end it.
DROP SCHEMA IF EXISTS etl_test_quotes CASCADE;
CREATE SCHEMA etl_test_quotes;
SET search_path TO etl_test_quotes;
DO $$ BEGIN
  IF current_schema() IS DISTINCT FROM 'etl_test_quotes' THEN
    RAISE EXCEPTION 'search_path is %, expected etl_test_quotes', current_schema();
  END IF;
END $$;

-- Twice: DROP TABLE + CREATE TABLE inside the file's BEGIN/COMMIT makes the
-- load idempotent.
\i etl/test/tmp/load_yahoo_quotes.sql
\i etl/test/tmp/load_yahoo_quotes.sql

DO $$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM yahoo_quotes;
  IF n <> 6 THEN
    RAISE EXCEPTION 'yahoo_quotes has % rows, expected 6', n;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM yahoo_quotes
    WHERE symbol = 'MSFT' AND bar_date = '2026-11-05' AND open IS NULL
  ) THEN
    RAISE EXCEPTION 'MSFT 2026-11-05 open should load as NULL';
  END IF;
END $$;

-- Buy and sell read yahoo_quotes. The run is Friday 2026-11-06 17:00
-- America/New_York (run.sh replaces NOW()). The real signals is a view in
-- public; this stub has the columns buy_alerts.sql reads.
CREATE TABLE signals (
  signal_name text,
  date date,
  ticker text,
  analyst_projections_count double precision,
  average_projected double precision
);
INSERT INTO signals VALUES ('yahoo_and_tipranks_1d_recency', '2026-11-06', 'AAPL', 3, 50);

-- alerts and positions are no longer created by buy_alerts.sql; run the
-- rebuild first so they exist (empty, from the seeded tmp state CSVs).
\i etl/test/tmp/database_rebuild.sql

\i etl/test/tmp/buy_alerts.sql

-- buy_alerts.sql wrote etl/test/tmp/state/*.csv via the tmp export. Reload it
-- into a temp table and verify AAPL is in it: the export is how make
-- database_rebuild sees the next run.
CREATE TEMP TABLE _exported_positions (LIKE positions);
\copy _exported_positions FROM 'etl/test/tmp/state/positions.csv' WITH CSV HEADER
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM _exported_positions WHERE symbol = 'AAPL' AND open AND profile = 'test'
  ) THEN
    RAISE EXCEPTION 'exported positions.csv does not contain an open AAPL row';
  END IF;
END $$;
DROP TABLE _exported_positions;

DO $$
DECLARE
  p double precision;
BEGIN
  SELECT price INTO p FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'test';
  IF p IS DISTINCT FROM 210 THEN
    RAISE EXCEPTION 'AAPL buy price is %, expected the 2026-11-06 close 210', p;
  END IF;
END $$;

-- MSFT bought at 100 on 2026-11-04 sees closes 100, 99, 95: dd at 95.
WITH a AS (
  INSERT INTO alerts (
    profile, type, alerted_at, alert_strategy, signal_name, signal_date,
    symbol, analysts, percent, strength
  )
  VALUES (
    'test', 'buy', '2026-11-04 22:00+00', 'at >2 >40%', 'yahoo_and_tipranks_any_recency',
    '2026-11-04', 'MSFT', 3, 50, 15
  )
  RETURNING id, signal_date
)
INSERT INTO positions (profile, alert_id, signal_date, symbol, open, lots, buy_date, price)
SELECT 'test', id, signal_date, 'MSFT', true, 1, timestamptz '2026-11-04 22:00+00', 100 FROM a;

\i etl/test/tmp/sell_alerts.sql

DO $$
DECLARE
  r record;
BEGIN
  SELECT open, sell_reason, sell_price INTO r FROM positions WHERE symbol = 'MSFT' AND profile = 'test';
  IF r.open OR r.sell_reason IS DISTINCT FROM 'dd' OR r.sell_price IS DISTINCT FROM 95 THEN
    RAISE EXCEPTION 'MSFT is open=% reason=% price=%, expected closed dd at 95',
      r.open, r.sell_reason, r.sell_price;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'test') THEN
    RAISE EXCEPTION 'AAPL should still be open';
  END IF;
END $$;

-- A bar after the run date must be invisible. AAPL closing at 1 on
-- 2026-11-09 would sell it on dd if sell read past 2026-11-06.
INSERT INTO yahoo_quotes VALUES ('2026-11-09', 'AAPL', 1, 1, 1, 1);
\i etl/test/tmp/sell_alerts.sql
\i etl/test/tmp/buy_alerts.sql

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND price = 210 AND profile = 'test') THEN
    RAISE EXCEPTION 'AAPL should still be open at 210; a later bar leaked into the run';
  END IF;
END $$;

-- A second profile can hold the same symbol open. A sell on test must not
-- close it, and the unique open-position index is per profile.
WITH a AS (
  INSERT INTO alerts (
    profile, type, alerted_at, alert_strategy, signal_name, signal_date,
    symbol, analysts, percent, strength
  )
  VALUES (
    'other', 'buy', '2026-11-04 22:00+00', 'at >2 >40%', 'yahoo_and_tipranks_any_recency',
    '2026-11-04', 'AAPL', 3, 50, 15
  )
  RETURNING id, signal_date
)
INSERT INTO positions (profile, alert_id, signal_date, symbol, open, lots, buy_date, price)
SELECT 'other', id, signal_date, 'AAPL', true, 1, timestamptz '2026-11-04 22:00+00', 100 FROM a;

WITH a AS (
  INSERT INTO alerts (
    profile, type, alerted_at, alert_strategy, signal_name, signal_date,
    symbol, analysts, percent, strength
  )
  VALUES (
    'other', 'buy', '2026-11-04 22:00+00', 'at >2 >40%', 'yahoo_and_tipranks_any_recency',
    '2026-11-04', 'MSFT', 3, 50, 15
  )
  RETURNING id, signal_date
)
INSERT INTO positions (profile, alert_id, signal_date, symbol, open, lots, buy_date, price)
SELECT 'other', id, signal_date, 'MSFT', true, 1, timestamptz '2026-11-04 22:00+00', 100 FROM a;

\i etl/test/tmp/sell_alerts.sql

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'other' AND price = 100) THEN
    RAISE EXCEPTION 'other profile AAPL should stay open after a test sell';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'MSFT' AND open AND profile = 'other') THEN
    RAISE EXCEPTION 'other profile MSFT should stay open after a test sell';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'test') THEN
    RAISE EXCEPTION 'test profile AAPL should still be open';
  END IF;
END $$;

-- A buy on a third profile must open AAPL even though test and other already
-- hold it. The open-position check and ON CONFLICT key are per profile.
\set profile fresh
\i etl/test/tmp/buy_alerts.sql
\set profile test

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'fresh' AND price = 210) THEN
    RAISE EXCEPTION 'fresh profile should open AAPL at 210 while other profiles already hold it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'other' AND price = 100) THEN
    RAISE EXCEPTION 'other profile AAPL should stay open after a fresh buy';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM positions WHERE symbol = 'AAPL' AND open AND profile = 'test' AND price = 210) THEN
    RAISE EXCEPTION 'test profile AAPL should stay open after a fresh buy';
  END IF;
END $$;

\echo 'PASS: etl/test/quotes.sql'

