#!/bin/sh
# macOS / Linux
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js was not found. Install the LTS version from https://nodejs.org/.' >&2
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  echo 'Git was not found. Install it to save and restore history.' >&2
fi
if ! node -e "const fs=require('node:fs');const d=require('./package.json').dependencies||{};process.exit(Object.keys(d).every(n=>fs.existsSync('node_modules/'+n+'/package.json'))?0:1)"; then
  echo 'Installing dependencies.'
  if ! npm ci --omit=dev --no-audit --no-fund; then
    echo 'Could not install dependencies.' >&2
    exit 1
  fi
fi
while :; do
  if node server/kernel.js "$@"; then
    exit 0
  else
    status=$?
  fi
  [ "$status" -eq 75 ] || exit "$status"
  echo 'Restarting.'
done
