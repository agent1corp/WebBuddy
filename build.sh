#!/usr/bin/env bash
# WebBuddy build wrapper (macOS / Linux / WSL).
set -euo pipefail
cd "$(dirname "$0")"

PYTHON_BIN="${PYTHON_BIN:-}"
if [[ -z "$PYTHON_BIN" ]]; then
  for candidate in python3 python; do
    if command -v "$candidate" >/dev/null 2>&1; then
      PYTHON_BIN="$candidate"
      break
    fi
  done
fi

if [[ -z "$PYTHON_BIN" ]]; then
  echo "Python 3 is required to build WebBuddy." >&2
  exit 1
fi

exec "$PYTHON_BIN" build.py "$@"
