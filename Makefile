SHELL := /bin/bash

# PROFILE=name make ... sets an environment variable. -include .env would
# otherwise replace it with the file value. Save the caller value first.
# make ... PROFILE=name is a command-line variable and already wins.
ifeq ($(origin PROFILE),environment)
PROFILE_CALLER := $(PROFILE)
endif

# Load .env file if it exists
-include .env
export

ifdef PROFILE_CALLER
override PROFILE := $(PROFILE_CALLER)
export PROFILE
endif

# Local dev sources nvm (.nvmrc). The alert-bot image has that Node on PATH.
# Recipes call ./nvm-run so both work.

# ---------------------------------------------------------------------------
# Shared configuration
# ---------------------------------------------------------------------------
# URL is overridable from the command line, e.g.:
#   make analyst-recommendation-py URL='https://...'
URL ?= https://www.google.com/finance/beta/quote/NVDA:NASDAQ?window=YTD&tab=analysis

# Reference output that every implementation must reproduce. Not named FIXTURE:
# export would overwrite FIXTURE=1 for make positions-explorer.
EXPECTED_JSON := docs/tasks/analyst-recommendation/expected.json

# $(call diff-against-fixture,<stdout capture file>)
# Compares parsed JSON: json.tool normalizes whitespace and sorts keys.
# Reuse this macro from every `<task>-<tech>-test` target so all
# implementations are validated the same way.
define diff-against-fixture
@diff <(./penv python -m json.tool --sort-keys $(1)) \
      <(./penv python -m json.tool --sort-keys $(EXPECTED_JSON)) \
  && echo 'PASS: $(1) matches $(EXPECTED_JSON)'
endef

# ---------------------------------------------------------------------------
# Adding a new implementation (e.g. JavaScript, Go, Rust, ...)
# ---------------------------------------------------------------------------
# Naming convention: <task>-<tech> for the runner, <task>-<tech>-test for the
# test. The runner MUST print pure JSON to stdout (no logs), so the test can
# capture stdout to a file and diff it against $(EXPECTED_JSON).
#
# Steps to add a new tech `<tech>` for task `analyst-recommendation`:
#   1. Put the script under `src/analyst-recommendation/dyi_<tech>/`.
#   2. Add two PHONY targets below:
#        analyst-recommendation-<tech>:
#        	@<runner> src/analyst-recommendation/dyi_<tech>/<script> '$(URL)'
#        analyst-recommendation-<tech>-test:
#        	@$(MAKE) --no-print-directory analyst-recommendation-<tech> URL='$(URL)' \
#        	    > /tmp/analyst-recommendation-<tech>.json
#        	$(call diff-against-fixture,/tmp/analyst-recommendation-<tech>.json)
#   3. Add both target names to the .PHONY line.
#
# The runner must be silent on stdout except for the final JSON; put any
# progress/debug output on stderr so the captured file stays valid JSON.
# ---------------------------------------------------------------------------

.PHONY: analyst-recommendation-py analyst-recommendation-py-test \
        analyst-recommendation-js analyst-recommendation-js-test \
        scrape_analyst_recommendations scrape_analyst_recommendations-test symbols_exchange \
        download_fortune_500 download_yahoo_quotes write_joint_analyst_recommendations etl winrate backtest \
        alert\:buy alert\:buy-truncate alert_bot docker\:alert_bot notify_alerts \
        alert\:sell sell_alerts positions-explorer positions-explorer-static \
        database_rebuild database_export require_profile

analyst-recommendation-py:
	@./penv python src/analyst-recommendation/dyi_python/scrape_analyst_recommendation.py '$(URL)'

analyst-recommendation-py-test:
	@$(MAKE) --no-print-directory analyst-recommendation-py URL='$(URL)' > /tmp/analyst-recommendation-py.json
	$(call diff-against-fixture,/tmp/analyst-recommendation-py.json)

analyst-recommendation-js:
	@./nvm-run node src/analyst-recommendation/dyi_javascript/scrape_analyst_recommendation.js '$(URL)'

analyst-recommendation-js-test:
	@$(MAKE) --no-print-directory analyst-recommendation-js URL='$(URL)' > /tmp/analyst-recommendation-js.json
	$(call diff-against-fixture,/tmp/analyst-recommendation-js.json)

# ---------------------------------------------------------------------------
# Data downloads
# ---------------------------------------------------------------------------

symbols_exchange:
	@./nvm-run node src/symbols-exchange/fetch_symbols_exchange.js

# Scrapes Google, Yahoo, and TipRanks into data/analyst_recomendation/<source>/, then joins
# per-date/symbol CSVs into data/analyst_recomendation/all_symbols_per_date_and_symbol*.csv.
# Override limit (LIMIT=10 allows 1 symbol failure; more than 10% fails the source):
#   LIMIT=10 make scrape_analyst_recommendations
#   NODE_CONFIG='{"analyst_recommendations": {"limit": 10}}' make scrape_analyst_recommendations
# Skip symbols whose JSON already exists (TipRanks is expensive; prefer this on reruns):
#   SKIP_EXISTING=1 make scrape_analyst_recommendations
#   NODE_CONFIG='{"analyst_recommendations": {"skip_existing": true}}' make scrape_analyst_recommendations
# Run one source only (google, yahoo, or tipranks):
#   SOURCE=yahoo make scrape_analyst_recommendations
#   SOURCE=tipranks make scrape_analyst_recommendations
#   SKIP_EXISTING=1 SOURCE=tipranks make scrape_analyst_recommendations
#   NODE_CONFIG='{"analyst_recommendations": {"source": "yahoo"}}' make scrape_analyst_recommendations
# TipRanks live fetches read TIP_RANKS_API_KEY from .env (make exports it). Cache hits do not. Do not put the key in config.
# Does not commit. alert_bot commits the scrape data before sell and buy,
# so the HTML and JSON cache is on main even if a later step fails.
SOURCE ?=
SKIP_EXISTING ?=

scrape_analyst_recommendations: symbols_exchange
	@time ./nvm-run node src/analyst-recommendation/dyi_javascript/scrape_analyst_recommendations.js $(if $(SOURCE),--source=$(SOURCE)) $(if $(SKIP_EXISTING),--skip-existing)

scrape_analyst_recommendations-test:
	@./nvm-run npm run --silent test:e2e

download_fortune_500:
	@set -euo pipefail; \
	$(call run_once,download_fortune_500,mkdir -p data/fortune_500 && curl -fsSL https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv -o data/fortune_500/symbols.csv)

# Daily Yahoo chart responses for every symbol in data/fortune_500/symbols.csv.
# Writes data/yahoo_quotes/quotes.csv (ticker, raw JSON response) and
# data/yahoo_quotes/all_symbols_per_date_and_symbol.csv
# (date, symbol, open, high, low, close; date is America/New_York), then
# replaces the yahoo_quotes table with those bars. Requires DATABASE_URL.
download_yahoo_quotes: download_fortune_500
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@set -euo pipefail; \
	$(call run_once,download_yahoo_quotes,./penv python etl/download_yahoo_quotes.py)
	@psql "$$DATABASE_URL" -v ON_ERROR_STOP=1 -f etl/load_yahoo_quotes.sql

# ---------------------------------------------------------------------------
# Database operations
# ---------------------------------------------------------------------------

# Rebuild per-source and joint CSVs from data/analyst_recomendation/<source>/<symbol>.json.
# Join one source only (google, yahoo, or tipranks). That replaces the joint CSVs with
# that source's columns only (SOURCE=tipranks keeps only tipranks_* columns, same as
# SOURCE=yahoo keeps only yahoo_* columns):
#   SOURCE=yahoo make write_joint_analyst_recommendations
#   SOURCE=tipranks make write_joint_analyst_recommendations
write_joint_analyst_recommendations:
	@./nvm-run node src/analyst-recommendation/dyi_javascript/scrape_analyst_recommendations.js --join-only $(if $(SOURCE),--source=$(SOURCE))

# Rebuild CSVs from per-symbol JSON, copy Yahoo, Google, and TipRanks into
# database tables, pool all_sources (Yahoo + TipRanks) and yahoo_and_google,
# then export ranked signals.
# Requires DATABASE_URL environment variable to be set.
# Example:
#   export DATABASE_URL="postgresql://myuser:secret@mydb.xxxx.us-east-1.rds.amazonaws.com:5432/mydb?sslmode=require"
#   make etl
etl: write_joint_analyst_recommendations
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@day=$$(date +%Y_%m_%d); \
	sed -E "s/(^|[^A-Za-z0-9_])_raw_signals([^A-Za-z0-9_]|$$)/\\1_raw_signals_$$day\\2/g" etl/etl.sql \
	| psql "$$DATABASE_URL" -v ON_ERROR_STOP=1 -f -

# Point-in-time analyst win rates from Yahoo prices. Run after `make etl`
# so _raw_signals exists. Replaces the recency view with the win-rate weights.
winrate: download_yahoo_quotes
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@psql "$$DATABASE_URL" -v ON_ERROR_STOP=1 -f etl/winrate.sql

# Today's buy alerts from the signals view. Run after `make etl`, on a weekday
# at or after 16:00 America/New_York, once the daily bars include that date.
# The order is the next session's open. Refreshes Yahoo quotes and the
# yahoo_quotes table, then replaces NOW() with ALERT_AT (default: now, UTC).
# alert_bot exports one value so sell, buy, and notify share it.
#   PROFILE=default make alert:buy
#   PROFILE=default ALERT_AT='2026-11-06 22:00:00+0000' make alert:buy
alert\:buy: require_profile download_yahoo_quotes
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@export ALERT_AT="$${ALERT_AT:-$$(date -u '+%Y-%m-%d %H:%M:%S%z')}"; \
	sed "s/NOW()/TIMESTAMPTZ '$$ALERT_AT'/g" etl/buy_alerts.sql | psql "$$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -v profile="$$PROFILE" -f -

# Wipe one profile's alerts and positions. Use before a clean backfill. Other
# profiles stay. Also writes the remaining state to data/state so the next
# make database_rebuild does not restore the deleted rows.
#   PROFILE=default make alert:buy-truncate
alert\:buy-truncate:
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@$(call require_profile)
	@psql "$$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -v profile="$$PROFILE" -f etl/alert_buy_truncate.sql

# ---------------------------------------------------------------------------
# Long-lived state
# ---------------------------------------------------------------------------
# Only raw_signals, alerts, and positions carry data between runs. They live in
# data/state/*.csv and are loaded by make database_rebuild. make alert_bot
# assumes a live database and does not rebuild. etl/alert_bot_cron.sh runs the
# rebuild first so cron and Docker start from an empty Postgres.

# Drop, recreate, and reload raw_signals, alerts, and positions from
# data/state/. psql -1 wraps the whole file in a transaction so a failure
# leaves the live tables in place.
#   make database_rebuild
database_rebuild:
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@psql "$$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -f etl/database_rebuild.sql

# Write data/state/*.csv from the live database. Run once to seed the files,
# and again whenever a manual DB change needs to be captured. The main flow
# exports on every change, so a normal run does not need this.
#   make database_export
database_export:
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@mkdir -p data/state
	@psql "$$DATABASE_URL" -v ON_ERROR_STOP=1 -f etl/export_raw_signals.sql
	@psql "$$DATABASE_URL" -v ON_ERROR_STOP=1 -f etl/export_book.sql

# Stage, commit with the given message, and push to main. $(2) lists the
# paths to include so a dirty working tree does not sweep unrelated files in.
# A no-op (nothing changed under those paths) is silently skipped.
define alert_bot_commit
	git add -A -- $(2); \
	if ! git diff --cached --quiet -- $(2); then \
		git commit -m "$(1)" -- $(2); \
		git push origin HEAD:main; \
	fi
endef

# PROFILE names the positions book. Buy, sell, notify, truncate, and the
# positions explorer only touch that profile's alerts and positions.
# Required; there is no default. PROFILE=name make ... overrides PROFILE in .env.
#   PROFILE=default make alert_bot
#   make alert_bot PROFILE=default
define require_profile
	if [ -z "$${PROFILE:-}" ]; then echo "Error: PROFILE is not set" >&2; exit 1; fi; \
	if ! [[ "$$PROFILE" =~ ^[A-Za-z0-9_-]+$$ ]]; then echo "Error: PROFILE must match [A-Za-z0-9_-]+" >&2; exit 1; fi
endef

require_profile:
	@$(call require_profile)

# Run $(2) once per ALERT_AT, keyed by step $(1). Marker files live under
# data/state/execution_state/<ALERT_AT>/. Without ALERT_AT it always runs and
# writes no marker. Each caller runs under set -e, so a failed command never
# reaches the marker write.
define run_once
	if [ -n "$${ALERT_AT:-}" ] && ./penv python etl/execution_state.py is_done "$$ALERT_AT" $(1); then \
		echo "$(1): already done for $$ALERT_AT" >&2; \
	else \
		$(2); \
		if [ -n "$${ALERT_AT:-}" ]; then ./penv python etl/execution_state.py done "$$ALERT_AT" $(1); fi; \
	fi
endef

# One ALERT_AT for sell, buy, and notify. DRY_MODE=1 skips the analyst scrapes.
# Assumes a live database with raw_signals, alerts, and positions already in
# place (make database_rebuild loads them from data/state). The three source
# scrapes run in parallel; their cache is committed and pushed before etl.
# make etl upserts raw_signals and rebuilds the signals views, then its export
# is committed. Sell and buy export alerts and positions after they run.
#   PROFILE=default make alert_bot
#   PROFILE=default ALERT_AT='2026-11-06 22:00:00+0000' make alert_bot
#   PROFILE=default DRY_MODE=1 make alert_bot
alert_bot:
	@set -euo pipefail; \
	$(call require_profile); \
	export ALERT_AT="$${ALERT_AT:-$$(date -u '+%Y-%m-%d %H:%M:%S%z')}"; \
	$(MAKE) --no-print-directory download_fortune_500; \
	if [ "$${DRY_MODE:-}" != "1" ]; then \
		$(MAKE) --no-print-directory SOURCE=yahoo scrape_analyst_recommendations & p1=$$!; \
		$(MAKE) --no-print-directory SOURCE=tipranks scrape_analyst_recommendations & p2=$$!; \
		$(MAKE) --no-print-directory SOURCE=google scrape_analyst_recommendations & p3=$$!; \
		wait $$p1 && wait $$p2 && wait $$p3; \
		$(call alert_bot_commit,alert bot scrape,data/analyst_recomendation data/symbols_exchange.csv); \
	fi; \
	$(MAKE) --no-print-directory etl; \
	$(call alert_bot_commit,alert bot etl,data/state data/signals.csv); \
	$(MAKE) --no-print-directory alert:sell; \
	$(MAKE) --no-print-directory alert:buy; \
	$(call alert_bot_commit,alert bot execution,data/state data/fortune_500 data/yahoo_quotes); \
	$(MAKE) --no-print-directory notify_alerts

# Rebuild sa-alert-bot with no layer cache, then run it. The image clones the
# repo and runs make alert_bot. LIMIT comes from docker/limit.env.
# GIT_PAT comes from the environment, or from `gh auth token` when unset.
#   PROFILE=default make docker:alert_bot
docker\:alert_bot:
	@set -euo pipefail; \
	$(call require_profile); \
	docker compose -f docker/docker-compose.yml build --no-cache --pull alert-bot; \
	set -a; \
	source docker/limit.env; \
	set +a; \
	export GIT_PAT="$${GIT_PAT:-$$(gh auth token)}"; \
	docker compose -f docker/docker-compose.yml run --rm -e GIT_PAT -e LIMIT -e PROFILE alert-bot

# Sell open positions on 2.5% loss from entry (dd) or 15% giveback of the
# peak gain (pp), using the close of the run's New York date. The run must be
# a weekday at or after 16:00 America/New_York with that date in the daily
# bars. The order is the next session's open. ls is manual. Refreshes Yahoo
# quotes and the yahoo_quotes table, then replaces NOW() with ALERT_AT.
#   PROFILE=default make alert:sell
#   PROFILE=default ALERT_AT='2026-11-06 22:00:00+0000' make alert:sell
alert\:sell: require_profile download_yahoo_quotes
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@export ALERT_AT="$${ALERT_AT:-$$(date -u '+%Y-%m-%d %H:%M:%S%z')}"; \
	sed "s/NOW()/TIMESTAMPTZ '$$ALERT_AT'/g" etl/sell_alerts.sql | psql "$$DATABASE_URL" -1 -v ON_ERROR_STOP=1 -v profile="$$PROFILE" -f -

# Read alerts and positions for ALERT_AT and PROFILE, write
# data/alerts/<timestamp>-<profile>.json, email HTML.
#   PROFILE=default ALERT_AT='2026-11-06 00:03:00+02' make notify_alerts
notify_alerts:
	@if [ -z "$$DATABASE_URL" ]; then echo "Error: DATABASE_URL is not set"; exit 1; fi
	@$(call require_profile)
	@export ALERT_AT="$${ALERT_AT:-$$(date -u '+%Y-%m-%d %H:%M:%S%z')}"; \
	./nvm-run node etl/notify_alerts.js

# Quotes only, then alert:sell. No analyst scrape.
#   PROFILE=default make sell_alerts
#   PROFILE=default ALERT_AT='2026-11-06 22:00:00+0000' make sell_alerts
sell_alerts:
	@$(call require_profile)
	@./etl/sell_alerts.sh

# ---------------------------------------------------------------------------
# Backtests
# ---------------------------------------------------------------------------

backtest:
	@./penv python VectorBT/backtest.py

# ---------------------------------------------------------------------------
# Positions explorer
# ---------------------------------------------------------------------------

# Chart closes, positions, and analyst targets per symbol. Reads data/state/*.csv
# and data/yahoo_quotes/all_symbols_per_date_and_symbol.csv (written by
# make download_yahoo_quotes) once at startup; restart to pick up new files.
# DB=1 reads Postgres instead; it needs DATABASE_URL and a database loaded by
# make database_rebuild and make download_yahoo_quotes. FIXTURE=1 serves
# positions_explorer/lib/fixture.json and wins over DB=1. PORT defaults to 3000.
#   PROFILE=default make positions-explorer
#   PROFILE=default DB=1 make positions-explorer
#   FIXTURE=1 make positions-explorer
positions-explorer:
	@if [ "$${FIXTURE:-}" != "1" ]; then $(call require_profile); fi
	@./nvm-run node positions_explorer/server.js

# Static copy of the explorer that opens from file:// with no server, Node, or
# database. Reads the same sources as make positions-explorer (files by default,
# DB=1, FIXTURE=1) and writes dist/positions_explorer/<UTC timestamp>/index.html
# and data.js. Also updates dist/positions_explorer/latest to point at the new
# folder, so `open dist/positions_explorer/latest/index.html` always opens the
# most recent build. Prints that stable path.
#   PROFILE=default make positions-explorer-static
#   FIXTURE=1 make positions-explorer-static
positions-explorer-static:
	@if [ "$${FIXTURE:-}" != "1" ]; then $(call require_profile); fi
	@ts=$$(date -u +%Y%m%dT%H%M%SZ); \
	out=dist/positions_explorer/$$ts; \
	./nvm-run node positions_explorer/build_static.js "$$out" > /dev/null; \
	ln -sfn "$$ts" dist/positions_explorer/latest; \
	echo dist/positions_explorer/latest/index.html
