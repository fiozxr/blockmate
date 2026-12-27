@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo.
echo   ==============================================
echo    BLOCKMATE - Bedrock AI Companion Launcher
echo   ==============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [ERROR] Node.js is not installed.
  echo   Download Node.js LTS ^(^>= 22.5^) from https://nodejs.org/ and run start.bat again.
  pause
  exit /b 1
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo   [SETUP] Installing pnpm globally...
  call npm install -g pnpm
  if errorlevel 1 (
    echo   [ERROR] Failed to install pnpm. Try running as Administrator or install manually: npm install -g pnpm
    pause
    exit /b 1
  )
)

if not exist ".env" if exist ".env.example" (
  echo   [SETUP] Creating .env from .env.example...
  copy .env.example .env >nul
)

if not exist "node_modules" (
  echo   [SETUP] Installing dependencies ^(first run may take 1-2 minutes^)...
  call pnpm install
  if errorlevel 1 (
    echo   [ERROR] Dependency install failed. See output above.
    pause
    exit /b 1
  )
)

if not exist "apps\backend\dist\index.js" (
  echo   [BUILD] Building BLOCKMATE...
  call pnpm build
  if errorlevel 1 (
    echo   [ERROR] Build failed. See output above.
    pause
    exit /b 1
  )
)

node scripts\doctor.mjs

set "SKIP_HARNESS=%BLOCKMATE_SKIP_HARNESS%"
set "HARNESS_LIVE=0"
for %%A in (%*) do (
  if /I "%%~A"=="--skip-harness" set "SKIP_HARNESS=1"
  if /I "%%~A"=="--harness-live" set "HARNESS_LIVE=1"
)

if not "%SKIP_HARNESS%"=="1" (
  if "%HARNESS_LIVE%"=="1" (
    echo   [HARNESS] Running live AI provider tool-calling probe...
    node scripts\harness.mjs --use-saved
    if errorlevel 1 echo   [WARN] Live harness reported failures ^(continuing startup^).
  ) else (
    echo   [HARNESS] Running offline agent ^& Bedrock packet check...
    node scripts\harness.mjs
    if errorlevel 1 echo   [WARN] Harness reported failures ^(continuing startup^).
  )
)

echo.
echo   Opening http://127.0.0.1:4780 in your browser...
echo   Keep this window open while BLOCKMATE is running. Press Ctrl+C to stop.
echo.

start "" "http://127.0.0.1:4780"
call pnpm start
pause
