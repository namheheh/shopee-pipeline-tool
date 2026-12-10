@echo off
chcp 65001 >nul
title Shopee Pipeline Demo
cd /d %~dp0
echo Dang khoi dong Shopee Pipeline Demo...
echo Mo trinh duyet vao: http://localhost:4893
echo (Bam Ctrl+C de tat)
node server.js
if not %ERRORLEVEL%==0 pause
