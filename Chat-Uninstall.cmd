@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
set "CHANGED="
node setup.cjs chat uninstall || goto fail
pause
exit /b 0

:fail
echo Check integrations\openagents\README.md for troubleshooting.
pause
exit /b 1
