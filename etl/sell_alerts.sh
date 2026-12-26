#!/usr/bin/env bash
# Quotes only, then alert:sell. No analyst scrape.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
exec make --no-print-directory alert:sell
