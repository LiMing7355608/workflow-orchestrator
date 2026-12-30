@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul

rem Smart Library OS V2 offline candidate - Windows local stop entry.
rem Reads <app-root>\logs\app.pid written by deployment/candidate/launch.py and
rem stops only that process after verifying its command line is the candidate launcher.

set "SCRIPT_DIR=%~dp0"
if defined LIBRARY_APP_ROOT (
  for %%I in ("%LIBRARY_APP_ROOT%") do set "APP_ROOT=%%~fI"
) else if exist "%SCRIPT_DIR%app\main.py" (
  for %%I in ("%SCRIPT_DIR%.") do set "APP_ROOT=%%~fI"
) else if exist "%SCRIPT_DIR%..\..\app\main.py" (
  for %%I in ("%SCRIPT_DIR%..\..") do set "APP_ROOT=%%~fI"
) else if exist "%SCRIPT_DIR%..\app\main.py" (
  for %%I in ("%SCRIPT_DIR%..") do set "APP_ROOT=%%~fI"
) else (
  echo [stop] cannot locate app\main.py from "%SCRIPT_DIR%"
  exit /b 1
)

set "PID_FILE=%APP_ROOT%\logs\app.pid"
if not exist "%PID_FILE%" (
  echo [stop] no pid file at "%PID_FILE%"; nothing to stop
  exit /b 0
)
set "APP_PID="
set /p APP_PID=<"%PID_FILE%"
if not defined APP_PID (
  echo [stop] pid file is empty; removing "%PID_FILE%"
  del /q "%PID_FILE%" >nul 2>nul
  exit /b 0
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $pidValue=%APP_PID%; $proc=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $pidValue) -ErrorAction SilentlyContinue; if (-not $proc) { Write-Output ('[stop] process ' + $pidValue + ' is not running'); exit 0 }; if ($proc.CommandLine -notmatch 'candidate[\\/]launch\.py') { Write-Output ('[stop] refusing to stop pid ' + $pidValue + ': command line is not candidate launch.py'); exit 2 }; Stop-Process -Id $pidValue -Force -ErrorAction Stop; $deadline=(Get-Date).AddSeconds(10); while ((Get-Process -Id $pidValue -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }; Write-Output ('[stop] stopped process ' + $pidValue); exit 0"
set "STOP_CODE=%ERRORLEVEL%"
if "%STOP_CODE%"=="0" del /q "%PID_FILE%" >nul 2>nul
exit /b %STOP_CODE%
