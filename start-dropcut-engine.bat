@echo off
title DropCut Engine (127.0.0.1:48720)
cd /d "%~dp0engine"
echo Iniciando DropCut Engine (100%% Offline)...
node dist\server.js
pause
