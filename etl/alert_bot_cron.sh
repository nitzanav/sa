#!/usr/bin/env bash
set -euo pipefail

# Cron on macOS has a tiny PATH. Homebrew psql and make live in /opt/homebrew/bin.
# A missing directory on PATH is harmless in Docker.
export PATH="/opt/homebrew/bin:${PATH:-/usr/bin:/bin}"

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

log_dir="$root/data/logs"
mkdir -p "$log_dir"
log_file="$log_dir/sa-alert-bot.log"

echo "alert_bot log: $log_file"
# Makefile also loads .env. Cron itself needs PROFILE before make runs.
# Check after the log file exists so a missing PROFILE is written there.
{
  if [ -z "${PROFILE:-}" ] && [ -f "$root/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    source "$root/.env"
    set +a
  fi
  if [ -z "${PROFILE:-}" ]; then
    echo "Error: PROFILE is not set" >&2
    exit 1
  fi
  export PROFILE
  # database_rebuild loads raw_signals, alerts, and positions from data/state.
  # alert_bot assumes a live database, so the rebuild has to run first. On a live
  # Postgres the rebuild is a no-op change (drop, recreate, reload the same CSVs).
  # On an empty Postgres (cron, Docker) it creates the schema from scratch.
  make database_rebuild && make alert_bot
} 2>&1 | tee -a "$log_file"
