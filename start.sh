#!/bin/sh
# macOS / Linux
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  # i18n: missingNode.ja
  echo 'Node.js が見つかりません。https://nodejs.org/ から LTS 版をインストールしてください。' >&2
  # i18n: missingNode.en
  echo 'Node.js was not found. Install the LTS version from https://nodejs.org/.' >&2
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  # i18n: missingGit.ja
  echo 'Git が見つかりません。履歴の保存と復元には Git が必要です。' >&2
  # i18n: missingGit.en
  echo 'Git was not found. Install it to save and restore history.' >&2
fi
if ! node -e "const fs=require('node:fs');const d=require('./package.json').dependencies||{};process.exit(Object.keys(d).every(n=>fs.existsSync('node_modules/'+n+'/package.json'))?0:1)"; then
  # i18n: install.both
  echo '部品を準備しています。 / Installing dependencies.'
  if ! npm ci --omit=dev --no-audit --no-fund; then
    # i18n: installFailed.both
  echo '部品をインストールできませんでした。 / Could not install dependencies.' >&2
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
  # i18n: restart.both
  echo '再起動します。 / Restarting.'
done
