@echo off
title MITS 360 Momentum Survival Engine - Local Dashboard
cd /d "%~dp0"
echo Starting MITS 360 Momentum Survival Engine local HTTP server...
python scripts\serve_dashboard.py --port 8080
pause
