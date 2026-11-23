@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "server\node_modules" (
  echo 首次启动，安装后端依赖...
  cd server && call npm install --no-audit --no-fund && cd ..
)
if not exist "client\dist" (
  echo 首次启动，构建前端...
  cd client && call npm install --no-audit --no-fund && call npm run build && cd ..
)
cd server
node src/index.js
pause
