@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
set "PYEXE="
for %%F in (python.exe) do set "PYEXE=%%~$PATH:F"
if exist ".venv\Scripts\python.exe" set "PYEXE=%CD%\.venv\Scripts\python.exe"
if exist "backend\.venv\Scripts\python.exe" set "PYEXE=%CD%\backend\.venv\Scripts\python.exe"
if defined PYEXE (
  "%PYEXE%" "workflow-launch\launch.py" %*
  set "RC=%ERRORLEVEL%"
  goto finish
)
where py.exe >nul 2>nul && (
  py.exe -3 "workflow-launch\launch.py" %*
  set "RC=%ERRORLEVEL%"
  goto finish
)
echo Node.js 18+ or Python 3.9+ is required. No files or packages were installed.
set "RC=1"
:finish
popd
if not "%RC%"=="0" if not defined WORKFLOW_LAUNCH_NO_PAUSE pause
exit /b %RC%
