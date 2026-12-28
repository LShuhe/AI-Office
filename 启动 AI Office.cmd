@echo off
setlocal
pushd "%~dp0" || exit /b 1
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  echo AI Office requires Node.js 24.6 or newer. Please install Node.js and try again.
  pause
  popd
  exit /b 1
)
node.exe desktop\run.mjs
set "RESULT=%errorlevel%"
popd
if not "%RESULT%"=="0" pause
exit /b %RESULT%
