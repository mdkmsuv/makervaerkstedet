@echo off
setlocal
cd /d "%SystemRoot%\System32" || exit /b 1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Open-ControlPanel.ps1" %*
