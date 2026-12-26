-- Requires _run(alerted_at, profile). Stops the script unless this run is a finished
-- New York session: a weekday at or after 16:00 America/New_York, and
-- yahoo_quotes contains that date. Loads _bar for the caller.
-- The order placed from this run is the next session's open.
-- _bar holds bars up to the run's New York date only, so a run with an older
-- ALERT_AT never sees later quotes. Read prices through _bar, not yahoo_quotes.
-- Also stops when this profile's alerts or positions already have activity
-- after this run: runs of one profile must go forward in time. Another
-- profile's later activity does not block this run.

DROP TABLE IF EXISTS _session;
CREATE TEMP TABLE _session AS
SELECT
  (timezone('America/New_York', alerted_at))::date AS ny_date,
  (timezone('America/New_York', alerted_at))::time AS ny_time
FROM _run;

DROP TABLE IF EXISTS _bar;
CREATE TEMP TABLE _bar AS
SELECT q.bar_date, q.symbol, q.open, q.high, q.low, q.close
FROM yahoo_quotes q
CROSS JOIN _session s
WHERE q.bar_date <= s.ny_date;

DO $$
DECLARE
  ny_date date;
  ny_time time;
  last_bar date;
  run_at timestamptz;
  later timestamptz;
  run_profile text;
BEGIN
  SELECT s.ny_date, s.ny_time INTO ny_date, ny_time FROM _session s;
  SELECT MAX(bar_date) INTO last_bar FROM _bar;
  SELECT alerted_at, profile INTO run_at, run_profile FROM _run;
  IF run_profile IS NULL OR run_profile = '' THEN
    RAISE EXCEPTION 'profile is not set';
  END IF;
  IF ny_time < TIME '16:00' THEN
    RAISE EXCEPTION 'run % % is before the 16:00 America/New_York close', ny_date, ny_time;
  END IF;
  IF EXTRACT(DOW FROM ny_date) IN (0, 6) THEN
    RAISE EXCEPTION 'run date % is not a New York weekday', ny_date;
  END IF;
  IF last_bar IS DISTINCT FROM ny_date THEN
    RAISE EXCEPTION 'daily bars end on %, run date is %', last_bar, ny_date;
  END IF;
  SELECT MAX(t) INTO later FROM (
    SELECT alerted_at AS t FROM alerts WHERE profile = run_profile
    UNION ALL SELECT buy_date FROM positions WHERE profile = run_profile
    UNION ALL SELECT sell_date FROM positions WHERE profile = run_profile
  ) book
  WHERE t > run_at;
  IF later IS NOT NULL THEN
    RAISE EXCEPTION 'alerts or positions have activity at %, after this run at %', later, run_at;
  END IF;
END $$;
