@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
title Mind map

where node >nul 2>nul
if errorlevel 1 (
  rem i18n: missingNode.ja
  echo Node.js が見つかりません。https://nodejs.org/ から LTS 版をインストールしてください。 1>&2
  rem i18n: missingNode.en
  echo Node.js was not found. Install the LTS version from https://nodejs.org/. 1>&2
  exit /b 1
)
where git >nul 2>nul
if errorlevel 1 (
  rem i18n: missingGit.ja
  echo Git が見つかりません。履歴の保存と復元には Git が必要です。 1>&2
  rem i18n: missingGit.en
  echo Git was not found. Install it to save and restore history. 1>&2
)

node -e "const fs=require('node:fs');const d=require('./package.json').dependencies||{};process.exit(Object.keys(d).every(n=>fs.existsSync('node_modules/'+n+'/package.json'))?0:1)"
if errorlevel 1 (
  rem i18n: install.both
  echo 部品を準備しています。 / Installing dependencies.
  call npm ci --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    rem i18n: installFailed.both
  echo 部品をインストールできませんでした。 / Could not install dependencies. 1>&2
    exit /b 1
  )
)

:run
node server\kernel.js %*
set "AIMM_EXIT=%errorlevel%"
if "%AIMM_EXIT%"=="75" (
  rem i18n: restart.both
  echo 再起動します。 / Restarting.
  goto run
)
exit /b %AIMM_EXIT%
