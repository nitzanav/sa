#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"

if [ -z "${DATABASE_URL:-}" ] && [ -f "$root/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$root/.env"
  set +a
fi
if [ -z "${DATABASE_URL:-}" ]; then
  echo "Error: DATABASE_URL is not set" >&2
  exit 1
fi

tmp_dir=etl/test/tmp
state_dir=$tmp_dir/state
mkdir -p "$tmp_dir" "$state_dir"

# Seed empty state CSVs. Headers must match etl/database_rebuild.sql.
: > "$state_dir/alerts.csv"
printf 'id,profile,type,alerted_at,alert_strategy,signal_name,signal_date,symbol,analysts,percent,strength\n' \
  > "$state_dir/alerts.csv"
printf 'id,profile,alert_id,signal_date,symbol,open,lots,buy_date,price,sell_date,sell_price,sell_reason,peak_price\n' \
  > "$state_dir/positions.csv"
printf 'source,date,ticker,analyst,percent,projected_price,created_at,updated_at\n' \
  > "$state_dir/raw_signals.csv"

# Rewrite data/state/ to the tmp state dir in both the export files and every
# caller so the test never touches the real data/state/.
rewrite_state() {
  sed \
    -e "s|data/state/|$state_dir/|g" \
    -e "s|\\\\i etl/export_raw_signals.sql|\\\\i $tmp_dir/export_raw_signals.sql|g" \
    -e "s|\\\\i etl/export_book.sql|\\\\i $tmp_dir/export_book.sql|g"
}

rewrite_state < etl/export_raw_signals.sql > "$tmp_dir/export_raw_signals.sql"
rewrite_state < etl/export_book.sql > "$tmp_dir/export_book.sql"

# etl.sql test. raw_signals is created by database_rebuild.sql in the throwaway
# schema, and etl.sql upserts the scrape fixtures and exports the csv.
header=$'DROP SCHEMA IF EXISTS etl_test CASCADE;\nCREATE SCHEMA etl_test;\nSET search_path TO etl_test;\n'
{
  printf '%s' "$header"
  rewrite_state < etl/database_rebuild.sql
  rewrite_state < etl/etl.sql | sed \
    -e "s|data/analyst_recomendation/yahoo/all_symbols.csv|etl/test/fixtures/yahoo.csv|" \
    -e "s|data/analyst_recomendation/google/all_symbols.csv|etl/test/fixtures/google.csv|" \
    -e "s|data/analyst_recomendation/tipranks/all_symbols.csv|etl/test/fixtures/tipranks.csv|" \
    -e "s|data/signals.csv|etl/test/signals.csv|"
} > etl/test/etl_test.sql

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f etl/test/etl_test.sql
diff -u etl/test/expected/signals.csv etl/test/signals.csv

alert_at="2026-11-06 22:00:00+0000"  # Friday, 17:00 America/New_York
rewrite_state < etl/database_rebuild.sql > etl/test/tmp/database_rebuild.sql
sed "s|data/yahoo_quotes/all_symbols_per_date_and_symbol.csv|etl/test/fixtures/yahoo_quotes.csv|" \
  etl/load_yahoo_quotes.sql > etl/test/tmp/load_yahoo_quotes.sql
rewrite_state < etl/buy_alerts.sql \
  | sed "s/NOW()/TIMESTAMPTZ '$alert_at'/g" > etl/test/tmp/buy_alerts.sql
rewrite_state < etl/sell_alerts.sql \
  | sed "s/NOW()/TIMESTAMPTZ '$alert_at'/g" > etl/test/tmp/sell_alerts.sql
rewrite_state < etl/alert_buy_truncate.sql > etl/test/tmp/alert_buy_truncate.sql
if grep -nE 'public\.|search_path' etl/test/tmp/*.sql etl/assert_session_closed.sql; then
  echo "Error: SQL under test must not name a schema" >&2
  exit 1
fi
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v profile=test -f etl/test/quotes.sql

# The book from quotes.sql has activity at 2026-11-06 22:00. A run on
# 2026-11-05 has bars up to its date, but must stop on that later activity.
early_at="2026-11-05 22:00:00+0000"
if out=$({
  echo "SET search_path TO etl_test_quotes;"
  rewrite_state < etl/sell_alerts.sql | sed "s/NOW()/TIMESTAMPTZ '$early_at'/g"
} | psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -v profile=test -f - 2>&1); then
  echo "Error: a run before the book's latest activity should fail" >&2
  exit 1
fi
if ! grep -q 'after this run' <<<"$out"; then
  echo "Error: unexpected failure for the early run:" >&2
  echo "$out" >&2
  exit 1
fi
echo 'PASS: early run stops on later book activity'

# quotes.sql left later activity on profile test. A 2026-11-05 run of
# profile other must not stop on that, because the forward-only check is
# per profile.
if ! out=$({
  echo "SET search_path TO etl_test_quotes;"
  rewrite_state < etl/sell_alerts.sql | sed "s/NOW()/TIMESTAMPTZ '$early_at'/g"
} | psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -v profile=other -f - 2>&1); then
  echo "Error: a later run of another profile should not block this profile:" >&2
  echo "$out" >&2
  exit 1
fi
echo 'PASS: later activity on another profile does not block this run'

# Truncate must delete only the named profile. quotes.sql left rows on
# test, other, and fresh.
{
  echo "SET search_path TO etl_test_quotes;"
  cat etl/test/tmp/alert_buy_truncate.sql
} | psql "$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -v profile=test -f -
left=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM etl_test_quotes.alerts WHERE profile = 'test'")
kept=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM etl_test_quotes.alerts WHERE profile IN ('other', 'fresh')")
if [ "$left" != "0" ] || [ "$kept" = "0" ]; then
  echo "Error: truncate profile=test left test=$left other+fresh=$kept" >&2
  exit 1
fi
echo 'PASS: truncate deletes only the named profile'
