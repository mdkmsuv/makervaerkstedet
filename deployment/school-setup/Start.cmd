@echo off
setlocal
rem The desktop shortcut has no arguments. Explicit setup commands may use relative paths.
if "%~1"=="" (
  cd /d "%SystemRoot%\System32" || exit /b 1
)
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0Choose-Setup.ps1" %*
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
