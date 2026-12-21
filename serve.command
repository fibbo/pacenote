#!/bin/bash
# Builds Pacenote, serves it on http://localhost:8000 and opens it in the browser.
# The Sync button in the page downloads new activities from Garmin Connect; it needs a Garmin key, set in Settings.
# Close this window (or Ctrl+C) to stop.
cd "$(dirname "$0")"
PORT="${1:-8000}"
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 24 || (a === 24 && b >= 2) ? 0 : 1)' 2>/dev/null; then
  echo "Pacenote needs Node.js 24.2 or newer: https://nodejs.org"
  exit 1
fi
# Install the packages on the first run, and again when package-lock.json changed
if [ package-lock.json -nt node_modules/.package-lock.json ] && ! npm ci --silent; then
  echo "npm ci failed."
fi
if ! npm run --silent build; then
  echo "Build failed, serving the last build in dist/."
fi
exec node server/serve.ts --port "$PORT" --open
