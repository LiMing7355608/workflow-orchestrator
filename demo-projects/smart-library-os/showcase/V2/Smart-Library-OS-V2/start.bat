@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul

rem Smart Library OS V2 offline candidate - Windows local start entry.
rem Locates the application root, chooses the local Python runtime, and starts
rem app/main.py through deployment\candidate\launch.py bound to 127.0.0.1:8012.
rem Missing runtime DB is initialised from the control fixture; an existing DB
rem is validated read-only and preserved; an abnormal old DB is refused and kept.
rem
rem Runtime selection order:
rem   1) %LIBRARY_PYTHON% (explicit local runtime executable)
rem   2) <app-root>\runtime\python\python.exe (bundled runtime, if present)
rem   3) python on PATH
rem
rem Optional env: LIBRARY_DB_PATH, LIBRARY_PORT, LIBRARY_NO_BROWSER, LIBRARY_APP_ROOT.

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
  echo [start] cannot locate app\main.py from "%SCRIPT_DIR%"
  exit /b 1
)

if not defined LIBRARY_DB_PATH set "LIBRARY_DB_PATH=%APP_ROOT%\data\library.db"
if not defined LIBRARY_PORT set "LIBRARY_PORT=8012"

set "PYTHON_EXE="
if defined LIBRARY_PYTHON set "PYTHON_EXE=%LIBRARY_PYTHON%"
if not defined PYTHON_EXE if exist "%APP_ROOT%\runtime\python\python.exe" set "PYTHON_EXE=%APP_ROOT%\runtime\python\python.exe"
if not defined PYTHON_EXE set "PYTHON_EXE=python"

"%PYTHON_EXE%" --version >nul 2>nul
if errorlevel 1 (
  echo [start] python runtime not found: "%PYTHON_EXE%"
  echo [start] set LIBRARY_PYTHON to a Python 3.11+ executable or provide runtime\python\python.exe
  exit /b 9009
)

set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PYTHONDONTWRITEBYTECODE=1"
cd /d "%APP_ROOT%"

echo [start] appRoot=%APP_ROOT%
echo [start] db=%LIBRARY_DB_PATH%
echo [start] runtime="%PYTHON_EXE%"
echo [start] binding http://127.0.0.1:%LIBRARY_PORT%/

"%PYTHON_EXE%" "%APP_ROOT%\deployment\candidate\launch.py" --app-root "%APP_ROOT%" --db "%LIBRARY_DB_PATH%" --host 127.0.0.1 --port %LIBRARY_PORT% %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo [start] launch failed with exit code %EXIT_CODE%
  echo [start] see "%APP_ROOT%\logs\launch.log" and "%APP_ROOT%\logs\startup-failure.log"
)
exit /b %EXIT_CODE%
