@echo off
chcp 65001 >nul
cd /d "%~dp0client"
call npm install --no-audit --no-fund
call npm run build
echo 前端已构建到 client\dist
pause
