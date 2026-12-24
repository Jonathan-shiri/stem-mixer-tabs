@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_daemons.ps1"
start "" "http://localhost:5173"
