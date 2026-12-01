@echo off
setlocal
cd /d "%SystemRoot%\System32" || exit /b 1
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Manage-School.ps1"
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
