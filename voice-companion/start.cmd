@echo off
setlocal
pushd "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 LTS or newer, then run this launcher again.
  goto failed
)
if "%~1"=="--live" if not exist "node_modules\@microsoft\agent-host-protocol\package.json" (
  echo Installing the pinned AHP dependencies...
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
