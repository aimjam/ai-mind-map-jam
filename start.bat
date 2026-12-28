@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
title Mind map

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install the LTS version from https://nodejs.org/. 1>&2
  exit /b 1
)
where git >nul 2>nul
if errorlevel 1 (
  echo Git was not found. Install it to save and restore history. 1>&2
)

node -e "const fs=require('node:fs');const d=require('./package.json').dependencies||{};process.exit(Object.keys(d).every(n=>fs.existsSync('node_modules/'+n+'/package.json'))?0:1)"
if errorlevel 1 (
  echo Installing dependencies.
  call npm ci --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo Could not install dependencies. 1>&2
    exit /b 1
  )
)

:run
node server\kernel.js %*
set "AIMM_EXIT=%errorlevel%"
if "%AIMM_EXIT%"=="75" (
  echo Restarting.
  goto run
)
exit /b %AIMM_EXIT%
