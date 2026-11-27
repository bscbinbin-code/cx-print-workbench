@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
    echo Install Node.js 24 or later, then run this file again.
    pause
    exit /b 1
)
node --env-file-if-exists=.env app/server.mjs --demo
if errorlevel 1 (
    pause
    exit /b 1
)
