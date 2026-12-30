@echo off
title RackTrack — Warehouse Rack Manager
cd /d "%~dp0"
echo Starting Warehouse Rack Manager...
echo Open your browser at http://127.0.0.1:8080
echo (Close this window to stop the server.)
echo.
start "" http://127.0.0.1:8080
python server.py
pause
