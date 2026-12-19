@echo off
setlocal
pushd "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 LTS or newer, then run this launcher again.
  goto failed
)
set "live="
if "%~1"=="--live" set "live=1"
if "%~1"=="--overlay" set "live=1"
if defined live if not exist "node_modules\@microsoft\copilot-sdk\package.json" (
  echo Installing the pinned voice and AHP dependencies...
  call npm.cmd ci --ignore-scripts --no-fund --no-audit
  if errorlevel 1 goto failed
)
node.exe server.mjs --open %*
if errorlevel 1 goto failed
popd
exit /b 0

:failed
popd
pause
exit /b 1
