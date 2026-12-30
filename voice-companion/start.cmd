@echo off
setlocal
pushd "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 LTS or newer, then run this launcher again.
  goto failed
)
node.exe server.mjs --install --open %*
if errorlevel 1 goto failed
popd
exit /b 0

:failed
popd
pause
exit /b 1
