@echo off
setlocal
cd /d "%~dp0"
set "SCOUT_NODE="
for /f "delims=" %%I in ('where node 2^>nul') do if not defined SCOUT_NODE set "SCOUT_NODE=%%I"
if not defined SCOUT_NODE if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe" set "SCOUT_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not defined SCOUT_NODE (
  echo College Football Scout needs Node.js 24 LTS, version 24.14 or later, including npm.
  echo Install it from https://nodejs.org/ and then run this launcher again.
  pause
  exit /b 1
)
"%SCOUT_NODE%" "%~dp0scripts\start.mjs"
set "SCOUT_EXIT_CODE=%ERRORLEVEL%"
if not "%SCOUT_EXIT_CODE%"=="0" pause
exit /b %SCOUT_EXIT_CODE%
