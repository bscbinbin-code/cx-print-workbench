@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
    echo Install Node.js 24 or later, then run this file again.
    pause
    exit /b 1
)
rem 显式选择局域网 Bambuddy。不设置 CXPRINT_CHANNEL 时启动的是 Bambu Connect。
set CXPRINT_CHANNEL=bambuddy
node --env-file-if-exists=.env app/server.mjs --live --open
if errorlevel 1 pause
