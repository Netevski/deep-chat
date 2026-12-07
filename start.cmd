@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js не найден.
  echo   Установите его с https://nodejs.org и запустите этот файл снова.
  echo.
  pause
  exit /b 1
)

echo.
echo   Запускаю Deep Chat...
node server.js

pause
