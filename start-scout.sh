#!/usr/bin/env sh
set -eu
SCOUT_PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'College Football Scout needs Node.js 24 LTS, version 24.14 or later, including npm.'
  printf '%s\n' 'Install it from https://nodejs.org/ and then run this launcher again.'
  exit 1
fi
exec node "$SCOUT_PROJECT_DIR/scripts/start.mjs"
