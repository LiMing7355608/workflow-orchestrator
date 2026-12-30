@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>nul
cd /d "%~dp0"
if not defined LIBRARY_PORT set "LIBRARY_PORT=8011"
if not defined LIBRARY_PYTHON set "LIBRARY_PYTHON=python"
set "PYTHONUTF8=1"
set "PYTHONDONTWRITEBYTECODE=1"
"%LIBRARY_PYTHON%" -B "%~dp0showcase_start.py" %*
exit /b %ERRORLEVEL%
