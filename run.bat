@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   DumbEmail - dev launcher
echo ============================================

REM --- ensure dependencies ---
if not exist "node_modules" (
  echo Installing dependencies ^(first run^)...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

REM --- ensure data folder ---
if not exist "data" mkdir data

REM --- ensure .env with generated secrets ---
if not exist ".env" (
  echo Creating .env with fresh secrets...
  node scripts\setup-env.mjs
)

REM --- free port 48213 if a stale dev server is holding it ---
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":48213" ^| findstr "LISTENING"') do (
  echo Killing stale process on port 48213 ^(pid %%a^)...
  taskkill /F /PID %%a >nul 2>&1
)

echo Starting dev server on http://localhost:48213 ...
start "" http://localhost:48213
call npm run dev

endlocal
