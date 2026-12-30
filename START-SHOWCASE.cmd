@echo off
setlocal
cd /d "%~dp0"
where pnpm >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 20+ and pnpm 10, then run this again.
  pause
  exit /b 1
)
if not exist "node_modules\.pnpm" (
  echo First launch: install locked dependencies. Package registry access may be needed.
  call pnpm install --frozen-lockfile
  if errorlevel 1 (
    echo Dependency installation failed. No historical Agent calls were started.
    pause
    exit /b 1
  )
)
call pnpm showcase
if errorlevel 1 pause
endlocal
